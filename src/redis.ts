import * as k8s from "@pulumi/kubernetes";
import { config } from "./config";

// Standard labels applied to every resource in this module
const commonLabels = {
    "app.kubernetes.io/part-of": "guestbook",
    "app.kubernetes.io/managed-by": "pulumi",
};

export function deployRedis(appNamespace: k8s.core.v1.Namespace) {
    const nsName = config.namespace;

    // ── Redis Master ──────────────────────────────────────────────────────────
    const masterLabels = {
        ...commonLabels,
        "app.kubernetes.io/name": "redis-master",
        "app.kubernetes.io/component": "database",
        app: "redis",
        role: "master",
        tier: "backend",
    };

    const redisMasterDeployment = new k8s.apps.v1.Deployment(
        "redis-master",
        {
            metadata: {
                name: "redis-master",
                namespace: nsName,
                labels: masterLabels,
            },
            spec: {
                replicas: 1,
                selector: { matchLabels: { app: "redis", role: "master" } },
                // Recreate strategy: only one master at a time — avoid split-brain
                strategy: { type: "Recreate" },
                template: {
                    metadata: { labels: masterLabels },
                    spec: {
                        // Pod-level security context: run all containers as redis user (uid 999)
                        securityContext: {
                            runAsNonRoot: true,
                            runAsUser: 999,
                            fsGroup: 999,
                            seccompProfile: { type: "RuntimeDefault" },
                        },
                        containers: [
                            {
                                name: "master",
                                // redis:6.0 was EOL April 2022 — upgraded to 7.2 (LTS)
                                image: "redis:7.2-alpine",
                                imagePullPolicy: "IfNotPresent",
                                ports: [{ name: "redis", containerPort: 6379 }],
                                resources: {
                                    requests: { cpu: "100m", memory: "128Mi" },
                                    limits: { cpu: "250m", memory: "256Mi" },
                                },
                                securityContext: {
                                    allowPrivilegeEscalation: false,
                                    readOnlyRootFilesystem: false, // Redis writes to /data
                                    capabilities: { drop: ["ALL"] },
                                },
                                readinessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                    failureThreshold: 3,
                                },
                                livenessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 15,
                                    periodSeconds: 20,
                                    failureThreshold: 3,
                                },
                                // Graceful shutdown: flush in-flight ops before SIGKILL
                                lifecycle: {
                                    preStop: {
                                        exec: { command: ["redis-cli", "SHUTDOWN", "SAVE"] },
                                    },
                                },
                            },
                        ],
                    },
                },
            },
        },
        { dependsOn: [appNamespace] },
    );

    const redisMasterService = new k8s.core.v1.Service(
        "redis-master-svc",
        {
            metadata: {
                name: "redis-master",
                namespace: nsName,
                labels: { ...commonLabels, "app.kubernetes.io/name": "redis-master" },
            },
            spec: {
                selector: { app: "redis", role: "master" },
                ports: [{ name: "redis", port: 6379, targetPort: 6379 }],
            },
        },
        { dependsOn: [redisMasterDeployment] },
    );

    // ── Redis Replica ─────────────────────────────────────────────────────────
    const replicaLabels = {
        ...commonLabels,
        "app.kubernetes.io/name": "redis-replica",
        "app.kubernetes.io/component": "database",
        app: "redis",
        role: "replica",
        tier: "backend",
    };

    const redisReplicaDeployment = new k8s.apps.v1.Deployment(
        "redis-replica",
        {
            metadata: {
                name: "redis-replica",
                namespace: nsName,
                labels: replicaLabels,
            },
            spec: {
                replicas: config.redisReplicaCount,
                selector: { matchLabels: { app: "redis", role: "replica" } },
                strategy: {
                    type: "RollingUpdate",
                    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 },
                },
                template: {
                    metadata: { labels: replicaLabels },
                    spec: {
                        securityContext: {
                            runAsNonRoot: true,
                            runAsUser: 999,
                            fsGroup: 999,
                            seccompProfile: { type: "RuntimeDefault" },
                        },
                        // Spread replicas across different nodes for HA
                        affinity: {
                            podAntiAffinity: {
                                preferredDuringSchedulingIgnoredDuringExecution: [
                                    {
                                        weight: 100,
                                        podAffinityTerm: {
                                            labelSelector: {
                                                matchLabels: { app: "redis", role: "replica" },
                                            },
                                            topologyKey: "kubernetes.io/hostname",
                                        },
                                    },
                                ],
                            },
                        },
                        containers: [
                            {
                                name: "replica",
                                image: "gcr.io/google_samples/gb-redisslave:v3",
                                imagePullPolicy: "IfNotPresent",
                                ports: [{ name: "redis", containerPort: 6379 }],
                                env: [{ name: "GET_HOSTS_FROM", value: "dns" }],
                                resources: {
                                    requests: { cpu: "100m", memory: "128Mi" },
                                    limits: { cpu: "250m", memory: "256Mi" },
                                },
                                securityContext: {
                                    allowPrivilegeEscalation: false,
                                    readOnlyRootFilesystem: false,
                                    capabilities: { drop: ["ALL"] },
                                },
                                readinessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                    failureThreshold: 3,
                                },
                                livenessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 15,
                                    periodSeconds: 20,
                                    failureThreshold: 3,
                                },
                            },
                        ],
                    },
                },
            },
        },
        { dependsOn: [redisMasterService] },
    );

    const redisReplicaService = new k8s.core.v1.Service(
        "redis-replica-svc",
        {
            metadata: {
                name: "redis-replica",
                namespace: nsName,
                labels: { ...commonLabels, "app.kubernetes.io/name": "redis-replica" },
            },
            spec: {
                selector: { app: "redis", role: "replica" },
                ports: [{ name: "redis", port: 6379, targetPort: 6379 }],
            },
        },
        { dependsOn: [redisReplicaDeployment] },
    );

    // PDB for Redis replicas — keep at least 1 available during node drain
    new k8s.policy.v1.PodDisruptionBudget(
        "redis-replica-pdb",
        {
            metadata: { name: "redis-replica-pdb", namespace: nsName },
            spec: {
                minAvailable: 1,
                selector: { matchLabels: { app: "redis", role: "replica" } },
            },
        },
        { dependsOn: [redisReplicaDeployment] },
    );

    return { redisMasterService, redisReplicaService };
}
