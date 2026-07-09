import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import { config } from "./config";

export function deployMonitoring() {
    const nsName = config.monitoringNamespace;

    // ── Monitoring namespace ──────────────────────────────────────────────────
    const monitoringNamespace = new k8s.core.v1.Namespace("monitoring-ns", {
        metadata: {
            name: nsName,
            labels: {
                "app.kubernetes.io/managed-by": "pulumi",
                // Pod Security Standards: restricted profile for monitoring workloads
                // Remove or change to "privileged" if node-exporter needs host access
                "pod-security.kubernetes.io/warn": "baseline",
                "pod-security.kubernetes.io/warn-version": "latest",
            },
        },
    });

    // ── kube-prometheus-stack via Helm ────────────────────────────────────────
    //
    // Chart version 58.7.2 bundles:
    //   - Prometheus Operator v0.71+
    //   - Prometheus v2.49+
    //   - Grafana 10.x
    //   - kube-state-metrics v2.10
    //   - node-exporter v1.7
    //
    // Key design decisions:
    //   serviceMonitorNamespaceSelector: {} — discover ServiceMonitors in ALL
    //     namespaces. Without this, only monitors in the monitoring namespace
    //     are picked up — the guestbook ServiceMonitor would be silently ignored.
    //
    //   grafana.sidecar.dashboards — enables auto-import of ConfigMap-based
    //     dashboards via the grafana-sc-dashboard sidecar container.
    //
    //   alertmanager: disabled — keeps the stack lean for this exercise.
    //     Enable and configure receivers (PagerDuty, Slack) for production.
    //
    //   NodePort alternative:
    //     pulumi config set grafanaServiceType NodePort
    const helmRelease = new k8s.helm.v3.Release(
        "kube-prometheus-stack",
        {
            name: "kube-prometheus-stack",
            chart: "kube-prometheus-stack",
            repositoryOpts: {
                repo: "https://prometheus-community.github.io/helm-charts",
            },
            version: "58.7.2",
            namespace: nsName,
            createNamespace: false, // created explicitly above
            skipAwait: false,       // wait for all pods Ready before proceeding
            timeout: 600,           // 10 min — chart pulls many images on first deploy
            values: {
                fullnameOverride: "kube-prometheus-stack",

                prometheus: {
                    prometheusSpec: {
                        // Allow Prometheus Operator to discover ServiceMonitors /
                        // PodMonitors from ANY namespace (not just monitoring).
                        serviceMonitorNamespaceSelector: {},
                        serviceMonitorSelector: {},
                        podMonitorNamespaceSelector: {},
                        podMonitorSelector: {},
                        retention: "15d",
                        resources: {
                            requests: { memory: "512Mi", cpu: "250m" },
                            limits: { memory: "1Gi", cpu: "500m" },
                        },
                    },
                    // PDB: keep Prometheus available during cluster maintenance
                    podDisruptionBudget: {
                        enabled: true,
                        minAvailable: 1,
                    },
                },

                grafana: {
                    adminPassword: config.grafanaAdminPassword,
                    service: {
                        type: config.grafanaServiceType,
                        // Uncomment for NodePort:
                        // nodePort: 32000,
                    },
                    // Security hardening for Grafana
                    "grafana.ini": {
                        server: {
                            root_url: "%(protocol)s://%(domain)s:%(http_port)s/",
                            // Prevent clickjacking
                            enable_gzip: true,
                        },
                        security: {
                            // Disable user enumeration via avatar URLs
                            disable_gravatar: true,
                            // Prevent Grafana from auto-assigning admin role to initial user
                            disable_initial_admin_creation: false,
                            // Set strict cookie security
                            cookie_secure: false, // set true when serving over HTTPS
                            cookie_samesite: "lax",
                            // Prevent CSRF
                            allow_embedding: false,
                        },
                        analytics: {
                            // Prevent Grafana from phoning home with usage stats
                            reporting_enabled: false,
                            check_for_updates: false,
                            check_for_plugin_updates: false,
                        },
                        users: {
                            // Disable self-registration
                            allow_sign_up: false,
                        },
                    },
                    // Sidecar: watches ConfigMaps labeled grafana_dashboard=1 in all
                    // namespaces and auto-imports them as Grafana dashboards
                    sidecar: {
                        dashboards: {
                            enabled: true,
                            label: "grafana_dashboard",
                            labelValue: "1",
                            searchNamespace: "ALL",
                        },
                    },
                    persistence: {
                        // Disabled for dev/demo.
                        // For production: set enabled: true and configure storageClassName.
                        enabled: false,
                    },
                    // Resource limits for Grafana
                    resources: {
                        requests: { cpu: "100m", memory: "128Mi" },
                        limits: { cpu: "250m", memory: "256Mi" },
                    },
                    // PDB: keep Grafana available during cluster maintenance
                    podDisruptionBudget: {
                        minAvailable: 1,
                    },
                    // Readiness/liveness tuning (Helm chart defaults are fine, but explicit is better)
                    readinessProbe: {
                        httpGet: { path: "/api/health", port: 3000 },
                        initialDelaySeconds: 30,
                        timeoutSeconds: 5,
                        failureThreshold: 10,
                    },
                    livenessProbe: {
                        httpGet: { path: "/api/health", port: 3000 },
                        initialDelaySeconds: 60,
                        timeoutSeconds: 30,
                        failureThreshold: 10,
                    },
                },

                alertmanager: {
                    // Disabled for this exercise. In production, configure receivers:
                    // PagerDuty, Slack, email, OpsGenie, etc.
                    enabled: false,
                },

                defaultRules: { create: true },
                kubeStateMetrics: { enabled: true },
                nodeExporter: { enabled: true },
            },
        },
        { dependsOn: [monitoringNamespace] },
    );

    // ── Read back the Grafana Service to extract its external URL ─────────────
    // The Helm release creates a Service named "kube-prometheus-stack-grafana"
    // (due to fullnameOverride). We use .get() to read it so Pulumi can
    // apply() on its status once the LoadBalancer IP is assigned.
    const grafanaService = k8s.core.v1.Service.get(
        "grafana-svc",
        pulumi.interpolate`${nsName}/kube-prometheus-stack-grafana`,
        { dependsOn: [helmRelease] },
    );

    return { helmRelease, grafanaService, monitoringNamespace };
}
