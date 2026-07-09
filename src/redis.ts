import * as k8s from "@pulumi/kubernetes";
import { config } from "./config";

export function deployRedis(appNamespace: k8s.core.v1.Namespace) {
    const nsName = config.namespace;
    const dependsOn = { dependsOn: [appNamespace] };

    // ── Redis Master ──────────────────────────────────────────────────────────
    const masterLabels = { app: "redis", role: "master", tier: "backend" };

    const redisMasterDeployment = new k8s.apps.v1.Deployment(
        "redis-master",
        {
            metadata: { name: "redis-master", namespace: nsName },
            spec: {
                replicas: 1,
                selector: { matchLabels: masterLabels },
                template: {
                    metadata: { labels: masterLabels },
                    spec: {
                        containers: [
                            {
                                name: "master",
                                image: "redis:6.0",
                                ports: [{ containerPort: 6379 }],
                                resources: {
                                    requests: { cpu: "100m", memory: "100Mi" },
                                    limits: { cpu: "250m", memory: "256Mi" },
                                },
                                readinessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                },
                                livenessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 15,
                                    periodSeconds: 20,
                                },
                            },
                        ],
                    },
                },
            },
        },
        dependsOn,
    );

    const redisMasterService = new k8s.core.v1.Service(
        "redis-master-svc",
        {
            metadata: { name: "redis-master", namespace: nsName },
            spec: {
                selector: masterLabels,
                ports: [{ port: 6379, targetPort: 6379 }],
            },
        },
        { dependsOn: [redisMasterDeployment] },
    );

    // ── Redis Replica ─────────────────────────────────────────────────────────
    const replicaLabels = { app: "redis", role: "replica", tier: "backend" };

    const redisReplicaDeployment = new k8s.apps.v1.Deployment(
        "redis-replica",
        {
            metadata: { name: "redis-replica", namespace: nsName },
            spec: {
                replicas: config.redisReplicaCount,
                selector: { matchLabels: replicaLabels },
                template: {
                    metadata: { labels: replicaLabels },
                    spec: {
                        containers: [
                            {
                                name: "replica",
                                image: "gcr.io/google_samples/gb-redisslave:v3",
                                ports: [{ containerPort: 6379 }],
                                env: [{ name: "GET_HOSTS_FROM", value: "dns" }],
                                resources: {
                                    requests: { cpu: "100m", memory: "100Mi" },
                                    limits: { cpu: "250m", memory: "256Mi" },
                                },
                                readinessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 5,
                                    periodSeconds: 10,
                                },
                                livenessProbe: {
                                    exec: { command: ["redis-cli", "ping"] },
                                    initialDelaySeconds: 15,
                                    periodSeconds: 20,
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
            metadata: { name: "redis-replica", namespace: nsName },
            spec: {
                selector: replicaLabels,
                ports: [{ port: 6379, targetPort: 6379 }],
            },
        },
        { dependsOn: [redisReplicaDeployment] },
    );

    return { redisMasterService, redisReplicaService };
}
