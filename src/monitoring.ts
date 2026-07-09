import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";
import { config } from "./config";

export function deployMonitoring() {
    const nsName = config.monitoringNamespace;

    // ── Monitoring namespace ──────────────────────────────────────────────────
    const monitoringNamespace = new k8s.core.v1.Namespace("monitoring-ns", {
        metadata: { name: nsName },
    });

    // ── kube-prometheus-stack via Helm ────────────────────────────────────────
    //
    // Chart version 58.7.2 ships:
    //   - Prometheus Operator v0.71+
    //   - Prometheus v2.49+
    //   - Grafana 10.x
    //   - kube-state-metrics v2.10
    //   - node-exporter v1.7
    //
    // Key settings explained:
    //   serviceMonitorNamespaceSelector: {} — discover ServiceMonitors in ALL namespaces
    //   serviceMonitorSelector: {}          — manage ALL ServiceMonitors (not just same namespace)
    //   grafana.sidecar.dashboards          — enables auto-import of ConfigMap-based dashboards
    //   alertmanager.enabled: false         — keep the stack lean for this exercise
    //
    // NodePort alternative:
    //   Set grafanaServiceType to "NodePort" via: pulumi config set grafanaServiceType NodePort
    //   Then add nodePort: 32000 under grafana.service in the values below.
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
            createNamespace: false, // we create it above
            skipAwait: false,       // wait for all pods to be Ready
            timeout: 600,           // 10-minute timeout for large chart
            values: {
                fullnameOverride: "kube-prometheus-stack",

                prometheus: {
                    prometheusSpec: {
                        // Allow Prometheus to discover ServiceMonitors from ANY namespace.
                        // Without this, only ServiceMonitors in the monitoring namespace are picked up.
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
                },

                grafana: {
                    adminPassword: config.grafanaAdminPassword,
                    service: {
                        type: config.grafanaServiceType,
                        // Uncomment below when grafanaServiceType is NodePort:
                        // nodePort: 32000,
                    },
                    sidecar: {
                        dashboards: {
                            enabled: true,
                            label: "grafana_dashboard",
                            labelValue: "1",
                            // Watch ConfigMaps across all namespaces for dashboards
                            searchNamespace: "ALL",
                        },
                    },
                    persistence: {
                        // Disabled for dev/demo. Enable with a StorageClass for production.
                        enabled: false,
                    },
                    // Grafana ini config — allow embedding and anonymous access if needed
                    "grafana.ini": {
                        server: { root_url: "%(protocol)s://%(domain)s:%(http_port)s/" },
                    },
                },

                alertmanager: {
                    // Disabled to keep the stack lean for this exercise
                    enabled: false,
                },

                defaultRules: { create: true },
                kubeStateMetrics: { enabled: true },
                nodeExporter: { enabled: true },
            },
        },
        { dependsOn: [monitoringNamespace] },
    );

    // ── Retrieve the Grafana Service to extract its URL ───────────────────────
    // The Helm release creates a Service named "kube-prometheus-stack-grafana"
    const grafanaService = k8s.core.v1.Service.get(
        "grafana-svc",
        pulumi.interpolate`${nsName}/kube-prometheus-stack-grafana`,
        { dependsOn: [helmRelease] },
    );

    return { helmRelease, grafanaService, monitoringNamespace };
}
