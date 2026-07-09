import * as k8s from "@pulumi/kubernetes";
import * as pulumi from "@pulumi/pulumi";

import { config } from "./config";
import { deployRedis } from "./redis";
import { deployFrontend } from "./frontend";
import { deployMonitoring } from "./monitoring";
import { createServiceMonitor } from "./servicemonitor";
import { createDashboard } from "./dashboards";

// ── 1. Application namespace ──────────────────────────────────────────────────
const appNamespace = new k8s.core.v1.Namespace("guestbook-ns", {
    metadata: { name: config.namespace },
});

// ── 2. Redis (master + replicas) ─────────────────────────────────────────────
const { redisMasterService, redisReplicaService } = deployRedis(appNamespace);

// ── 3. Guestbook frontend (php-redis + apache-exporter sidecar) ───────────────
const { frontendService, frontendMetricsService } = deployFrontend(
    appNamespace,
    redisMasterService,
    redisReplicaService,
);

// ── 4. Monitoring stack (kube-prometheus-stack via Helm) ──────────────────────
const { helmRelease, grafanaService } = deployMonitoring();

// ── 5. ServiceMonitor — wire frontend metrics into Prometheus ─────────────────
createServiceMonitor(helmRelease, frontendMetricsService);

// ── 6. Grafana dashboard ConfigMap (stretch goal) ────────────────────────────
createDashboard(helmRelease);

// ── Stack outputs ─────────────────────────────────────────────────────────────

/** Public URL for the Guestbook application */
export const guestbookUrl = frontendService.status.apply((status) => {
    const ingress = status.loadBalancer?.ingress?.[0];
    if (ingress?.ip) return `http://${ingress.ip}`;
    if (ingress?.hostname) return `http://${ingress.hostname}`;
    return "Pending — run: kubectl get svc frontend -n " + config.namespace;
});

/** Grafana dashboard URL */
export const grafanaUrl = grafanaService.status.apply((status) => {
    const ingress = status.loadBalancer?.ingress?.[0];
    if (ingress?.ip) return `http://${ingress.ip}`;
    if (ingress?.hostname) return `http://${ingress.hostname}`;
    return "Pending — run: kubectl get svc kube-prometheus-stack-grafana -n " + config.monitoringNamespace;
});

/** Grafana admin username (always "admin" for the default kube-prometheus-stack install) */
export const grafanaAdminUser = "admin";

/** Grafana admin password (secret — encrypted in Pulumi state) */
export const grafanaAdminPassword = pulumi.secret(config.grafanaAdminPassword);

/** Kubernetes namespace where the Guestbook app is deployed */
export const guestbookNamespace = config.namespace;

/** Kubernetes namespace where Prometheus and Grafana are deployed */
export const monitoringNamespace = config.monitoringNamespace;

/**
 * Prometheus is exposed as ClusterIP (internal only).
 * Use port-forwarding to access the Prometheus UI locally:
 *   kubectl port-forward svc/kube-prometheus-stack-prometheus 9090:9090 -n monitoring
 */
export const prometheusAccessNote =
    "Prometheus is ClusterIP only. Port-forward: " +
    "kubectl port-forward svc/kube-prometheus-stack-prometheus 9090:9090 -n " +
    config.monitoringNamespace;

/**
 * How to verify Guestbook metrics are being scraped:
 *   1. kubectl port-forward svc/kube-prometheus-stack-prometheus 9090:9090 -n monitoring
 *   2. Open http://localhost:9090/targets — look for "guestbook-frontend" target
 *   3. Query: rate(apache_accesses_total{namespace="guestbook"}[5m])
 */
export const metricsVerificationNote =
    'Verify scraping: open Prometheus Targets page and search for "guestbook-frontend". ' +
    'Query: rate(apache_accesses_total{namespace="guestbook"}[5m])';
