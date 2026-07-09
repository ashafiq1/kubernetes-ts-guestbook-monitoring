import * as k8s from "@pulumi/kubernetes";
import { config } from "./config";

export function createServiceMonitor(
    helmRelease: k8s.helm.v3.Release,
    frontendMetricsService: k8s.core.v1.Service,
) {
    // ── ServiceMonitor for the Guestbook Frontend ─────────────────────────────
    //
    // This tells the Prometheus Operator to scrape the "metrics" named port
    // (port 9117, served by the apache-exporter sidecar) on every Service
    // in the guestbook namespace that carries the label `monitoring: enabled`.
    //
    // Critical labels:
    //   release: kube-prometheus-stack — MUST match the Helm release name.
    //   The Prometheus Operator is configured (by the Helm chart) to only manage
    //   ServiceMonitors that carry this label. Without it, the ServiceMonitor
    //   will be silently ignored.
    //
    // Why namespace: monitoring?
    //   The ServiceMonitor itself lives in the monitoring namespace (where the
    //   operator runs). The namespaceSelector.matchNames points to the guestbook
    //   namespace where the Service lives.
    const frontendServiceMonitor = new k8s.apiextensions.CustomResource(
        "guestbook-frontend-sm",
        {
            apiVersion: "monitoring.coreos.com/v1",
            kind: "ServiceMonitor",
            metadata: {
                name: "guestbook-frontend",
                namespace: config.monitoringNamespace,
                labels: {
                    // MUST match the Helm release name for the operator to pick this up
                    release: "kube-prometheus-stack",
                },
            },
            spec: {
                // Look for Services in the guestbook namespace
                namespaceSelector: {
                    matchNames: [config.namespace],
                },
                // Match Services labeled monitoring: enabled
                selector: {
                    matchLabels: { monitoring: "enabled" },
                },
                // Scrape the named "metrics" port (9117) every 30 seconds
                endpoints: [
                    {
                        port: "metrics",
                        path: "/metrics",
                        interval: "30s",
                        scheme: "http",
                    },
                ],
            },
        },
        {
            // CRDs are installed by the Helm chart — wait for it before creating this
            dependsOn: [helmRelease, frontendMetricsService],
        },
    );

    return { frontendServiceMonitor };
}
