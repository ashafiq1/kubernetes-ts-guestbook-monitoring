import * as pulumi from "@pulumi/pulumi";

const cfg = new pulumi.Config();

export const config = {
    // Kubernetes namespaces
    namespace: cfg.get("namespace") ?? "guestbook",
    monitoringNamespace: cfg.get("monitoringNamespace") ?? "monitoring",

    // Redis
    redisReplicaCount: cfg.getNumber("redisReplicaCount") ?? 2,

    // Frontend
    frontendReplicaCount: cfg.getNumber("frontendReplicaCount") ?? 3,
    frontendImage: cfg.get("frontendImage") ?? "gcr.io/google-samples/gb-frontend:v4",
    frontendPort: 80,
    frontendMetricsPort: 9117, // apache-exporter sidecar

    // Grafana
    // To use NodePort instead of LoadBalancer (e.g. bare-metal/local clusters):
    //   pulumi config set grafanaServiceType NodePort
    grafanaServiceType: cfg.get("grafanaServiceType") ?? "LoadBalancer",
    grafanaAdminPassword: cfg.requireSecret("grafanaAdminPassword"),

    // Feature flags
    enableDashboard: cfg.getBoolean("enableDashboard") ?? true,
};
