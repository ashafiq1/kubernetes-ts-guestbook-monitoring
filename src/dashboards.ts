import * as k8s from "@pulumi/kubernetes";
import * as path from "path";
import * as fs from "fs";
import { config } from "./config";

export function createDashboard(helmRelease: k8s.helm.v3.Release) {
    if (!config.enableDashboard) {
        return { guestbookDashboardConfigMap: undefined };
    }

    // Read the dashboard JSON from the static asset file.
    // The Grafana sidecar (grafana-sc-dashboard) watches for ConfigMaps labeled
    // grafana_dashboard: "1" across all namespaces and auto-imports them into Grafana.
    const dashboardJson = fs.readFileSync(
        path.join(__dirname, "../../dashboards/guestbook.json"),
        "utf-8",
    );

    const guestbookDashboardConfigMap = new k8s.core.v1.ConfigMap(
        "guestbook-dashboard",
        {
            metadata: {
                name: "guestbook-dashboard",
                namespace: config.monitoringNamespace,
                labels: {
                    // This label triggers the Grafana sidecar to auto-import the dashboard.
                    // Must match grafana.sidecar.dashboards.label in the Helm values.
                    grafana_dashboard: "1",
                },
            },
            data: {
                "guestbook.json": dashboardJson,
            },
        },
        {
            // Grafana must be running (Helm release complete) before the sidecar
            // can pick up the ConfigMap
            dependsOn: [helmRelease],
        },
    );

    return { guestbookDashboardConfigMap };
}
