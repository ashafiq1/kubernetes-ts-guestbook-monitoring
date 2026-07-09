import * as k8s from "@pulumi/kubernetes";
import { config } from "./config";

const commonLabels = {
    "app.kubernetes.io/part-of": "guestbook",
    "app.kubernetes.io/managed-by": "pulumi",
};

export function deployFrontend(
    appNamespace: k8s.core.v1.Namespace,
    redisMasterService: k8s.core.v1.Service,
    redisReplicaService: k8s.core.v1.Service,
) {
    const nsName = config.namespace;
    const selectorLabels = { app: "guestbook", tier: "frontend" };
    const appLabels = {
        ...commonLabels,
        ...selectorLabels,
        "app.kubernetes.io/name": "guestbook-frontend",
        "app.kubernetes.io/component": "frontend",
    };

    // ── Frontend Deployment ───────────────────────────────────────────────────
    //
    // Two containers per pod:
    //   1. php-redis  — serves the Guestbook UI on :80
    //   2. apache-exporter — sidecar that scrapes Apache mod_status at
    //      localhost/server-status?auto and re-exposes Prometheus metrics on :9117
    //
    // Belt-and-suspenders: pod annotations enable the default kubernetes-pods
    // scrape job even if the ServiceMonitor is missing; the ServiceMonitor is
    // the primary and preferred path.
    const frontendDeployment = new k8s.apps.v1.Deployment(
        "frontend",
        {
            metadata: { name: "frontend", namespace: nsName, labels: appLabels },
            spec: {
                replicas: config.frontendReplicaCount,
                selector: { matchLabels: selectorLabels },
                // Zero-downtime rolling deploy: new pod is Ready before old one is removed
                strategy: {
                    type: "RollingUpdate",
                    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
                },
                template: {
                    metadata: {
                        labels: appLabels,
                        annotations: {
                            "prometheus.io/scrape": "true",
                            "prometheus.io/port": String(config.frontendMetricsPort),
                            "prometheus.io/path": "/metrics",
                        },
                    },
                    spec: {
                        // Pod-level security hardening
                        securityContext: {
                            seccompProfile: { type: "RuntimeDefault" },
                            // Note: gb-frontend:v4 runs as www-data (uid 33).
                            // runAsNonRoot is not set here because the image entrypoint
                            // briefly uses root to bind port 80 before dropping. Apache
                            // worker processes run as www-data. This is a limitation of
                            // the upstream demo image.
                        },
                        // Spread pods across nodes — if a node goes down, at least
                        // some frontend pods survive on other nodes
                        affinity: {
                            podAntiAffinity: {
                                preferredDuringSchedulingIgnoredDuringExecution: [
                                    {
                                        weight: 100,
                                        podAffinityTerm: {
                                            labelSelector: {
                                                matchLabels: selectorLabels,
                                            },
                                            topologyKey: "kubernetes.io/hostname",
                                        },
                                    },
                                ],
                            },
                        },
                        // Init container: wait for Redis master before starting app
                        // Prevents "connection refused" errors on startup
                        initContainers: [
                            {
                                name: "wait-for-redis",
                                image: "redis:7.2-alpine",
                                imagePullPolicy: "IfNotPresent",
                                command: [
                                    "sh", "-c",
                                    "until redis-cli -h redis-master ping; do echo 'waiting for redis-master'; sleep 2; done",
                                ],
                                resources: {
                                    requests: { cpu: "10m", memory: "16Mi" },
                                    limits: { cpu: "50m", memory: "32Mi" },
                                },
                                securityContext: {
                                    runAsNonRoot: true,
                                    runAsUser: 999,
                                    allowPrivilegeEscalation: false,
                                    capabilities: { drop: ["ALL"] },
                                },
                            },
                        ],
                        containers: [
                            {
                                name: "php-redis",
                                image: config.frontendImage,
                                imagePullPolicy: "IfNotPresent",
                                ports: [{ name: "http", containerPort: config.frontendPort }],
                                env: [{ name: "GET_HOSTS_FROM", value: "dns" }],
                                resources: {
                                    requests: { cpu: "100m", memory: "100Mi" },
                                    limits: { cpu: "500m", memory: "256Mi" },
                                },
                                securityContext: {
                                    allowPrivilegeEscalation: false,
                                    capabilities: { drop: ["ALL"] },
                                    // readOnlyRootFilesystem not set: Apache needs /tmp and /var/run
                                },
                                // startupProbe gives the PHP app up to 60s to start before
                                // liveness checks begin — prevents premature restarts
                                startupProbe: {
                                    httpGet: { path: "/", port: config.frontendPort },
                                    failureThreshold: 12,
                                    periodSeconds: 5,
                                },
                                readinessProbe: {
                                    httpGet: { path: "/", port: config.frontendPort },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                    failureThreshold: 3,
                                },
                                livenessProbe: {
                                    httpGet: { path: "/", port: config.frontendPort },
                                    initialDelaySeconds: 15,
                                    periodSeconds: 20,
                                    failureThreshold: 3,
                                },
                            },
                            {
                                // Apache exporter sidecar:
                                // Scrapes Apache mod_status → exposes Prometheus metrics on :9117
                                // bitnami image runs as non-root (uid 1001) by default
                                name: "apache-exporter",
                                image: "bitnami/apache-exporter:1.0.7",
                                imagePullPolicy: "IfNotPresent",
                                args: ["--scrape_uri=http://localhost/server-status?auto"],
                                ports: [{ name: "metrics", containerPort: config.frontendMetricsPort }],
                                resources: {
                                    requests: { cpu: "10m", memory: "16Mi" },
                                    limits: { cpu: "50m", memory: "32Mi" },
                                },
                                securityContext: {
                                    runAsNonRoot: true,
                                    runAsUser: 1001, // bitnami default non-root user
                                    allowPrivilegeEscalation: false,
                                    readOnlyRootFilesystem: true,
                                    capabilities: { drop: ["ALL"] },
                                },
                                readinessProbe: {
                                    httpGet: { path: "/metrics", port: config.frontendMetricsPort },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                    failureThreshold: 3,
                                },
                                livenessProbe: {
                                    httpGet: { path: "/metrics", port: config.frontendMetricsPort },
                                    initialDelaySeconds: 10,
                                    periodSeconds: 20,
                                    failureThreshold: 3,
                                },
                            },
                        ],
                    },
                },
            },
        },
        { dependsOn: [appNamespace, redisMasterService, redisReplicaService] },
    );

    // ── PodDisruptionBudget ───────────────────────────────────────────────────
    // Ensures at least 2 frontend pods remain available during node drains / upgrades
    new k8s.policy.v1.PodDisruptionBudget(
        "frontend-pdb",
        {
            metadata: { name: "frontend-pdb", namespace: nsName },
            spec: {
                minAvailable: 2,
                selector: { matchLabels: selectorLabels },
            },
        },
        { dependsOn: [frontendDeployment] },
    );

    // ── ClusterIP Service with named metrics port (for ServiceMonitor) ────────
    const frontendMetricsService = new k8s.core.v1.Service(
        "frontend-metrics-svc",
        {
            metadata: {
                name: "frontend-metrics",
                namespace: nsName,
                labels: {
                    ...appLabels,
                    monitoring: "enabled", // ServiceMonitor selector key
                },
            },
            spec: {
                selector: selectorLabels,
                ports: [
                    { name: "http", port: config.frontendPort, targetPort: config.frontendPort },
                    { name: "metrics", port: config.frontendMetricsPort, targetPort: config.frontendMetricsPort },
                ],
            },
        },
        { dependsOn: [frontendDeployment] },
    );

    // ── LoadBalancer Service for user-facing traffic ──────────────────────────
    const frontendService = new k8s.core.v1.Service(
        "frontend-svc",
        {
            metadata: {
                name: "frontend",
                namespace: nsName,
                labels: appLabels,
            },
            spec: {
                type: "LoadBalancer",
                selector: selectorLabels,
                ports: [{ name: "http", port: 80, targetPort: config.frontendPort }],
            },
        },
        { dependsOn: [frontendDeployment] },
    );

    return { frontendService, frontendMetricsService };
}
