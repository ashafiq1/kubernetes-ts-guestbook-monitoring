import * as k8s from "@pulumi/kubernetes";
import { config } from "./config";

export function deployFrontend(
    appNamespace: k8s.core.v1.Namespace,
    redisMasterService: k8s.core.v1.Service,
    redisReplicaService: k8s.core.v1.Service,
) {
    const nsName = config.namespace;
    const appLabels = { app: "guestbook", tier: "frontend" };

    // ── Frontend Deployment (php-redis + apache-exporter sidecar) ─────────────
    //
    // The apache-exporter sidecar scrapes Apache's mod_status endpoint at
    // localhost/server-status?auto and re-exposes metrics in Prometheus format
    // on port 9117 (/metrics). This gives real request-rate and worker metrics.
    //
    // Belt-and-suspenders: pod annotations are also set so the default
    // kubernetes-pods scrape job in kube-prometheus-stack can pick them up
    // even without the ServiceMonitor.
    const frontendDeployment = new k8s.apps.v1.Deployment(
        "frontend",
        {
            metadata: { name: "frontend", namespace: nsName },
            spec: {
                replicas: config.frontendReplicaCount,
                selector: { matchLabels: appLabels },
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
                        containers: [
                            {
                                name: "php-redis",
                                image: config.frontendImage,
                                ports: [{ containerPort: config.frontendPort }],
                                env: [{ name: "GET_HOSTS_FROM", value: "dns" }],
                                resources: {
                                    requests: { cpu: "100m", memory: "100Mi" },
                                    limits: { cpu: "500m", memory: "256Mi" },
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
                                // Apache exporter sidecar — exposes /metrics on port 9117
                                // Scrapes Apache's mod_status at localhost/server-status?auto
                                name: "apache-exporter",
                                image: "bitnami/apache-exporter:1.0.7",
                                args: ["--scrape_uri=http://localhost/server-status?auto"],
                                ports: [{ containerPort: config.frontendMetricsPort, name: "metrics" }],
                                resources: {
                                    requests: { cpu: "10m", memory: "16Mi" },
                                    limits: { cpu: "50m", memory: "32Mi" },
                                },
                            },
                        ],
                    },
                },
            },
        },
        { dependsOn: [appNamespace, redisMasterService, redisReplicaService] },
    );

    // ── ClusterIP Service with metrics port (for ServiceMonitor) ─────────────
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
                selector: appLabels,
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
            metadata: { name: "frontend", namespace: nsName },
            spec: {
                type: "LoadBalancer",
                selector: appLabels,
                ports: [{ port: 80, targetPort: config.frontendPort }],
            },
        },
        { dependsOn: [frontendDeployment] },
    );

    return { frontendService, frontendMetricsService };
}
