# Guestbook + Prometheus/Grafana Monitoring

A Pulumi TypeScript project that deploys the classic Kubernetes Guestbook application and adds full observability with Prometheus and Grafana.

## What's Deployed

| Component | Description |
|---|---|
| **Redis Master** | Single-pod Redis write endpoint |
| **Redis Replicas** | 2× read replicas |
| **Guestbook Frontend** | PHP app (3 replicas) + apache-exporter sidecar |
| **kube-prometheus-stack** | Prometheus Operator, Prometheus, Grafana, kube-state-metrics, node-exporter |
| **ServiceMonitor** | Wires Guestbook frontend metrics into Prometheus |
| **Grafana Dashboard** | Pre-built dashboard for request rates, Apache workers, CPU/memory |

## Architecture

```
┌─────────────────────────────────┐   ┌──────────────────────────────────────┐
│  namespace: guestbook           │   │  namespace: monitoring               │
│                                 │   │                                      │
│  ┌──────────────────────────┐   │   │  ┌──────────────────────────────┐   │
│  │  frontend (3 pods)       │   │   │  │  kube-prometheus-stack       │   │
│  │  ├─ php-redis :80        │   │   │  │  ├─ Prometheus               │   │
│  │  └─ apache-exporter :9117│◄──┼───┼──┤  ├─ Grafana (LoadBalancer)  │   │
│  └──────────┬───────────────┘   │   │  │  ├─ kube-state-metrics       │   │
│             │                   │   │  │  └─ node-exporter             │   │
│  ┌──────────▼───────────────┐   │   │  └──────────────────────────────┘   │
│  │  redis-master :6379      │   │   │                                      │
│  └──────────────────────────┘   │   │  ┌──────────────────────────────┐   │
│  ┌──────────────────────────┐   │   │  │  ServiceMonitor              │   │
│  │  redis-replica :6379     │   │   │  │  scrapes frontend :9117      │   │
│  └──────────────────────────┘   │   │  └──────────────────────────────┘   │
└─────────────────────────────────┘   └──────────────────────────────────────┘
```

## Prerequisites

- [Pulumi CLI](https://www.pulumi.com/docs/install/) v3+
- [Node.js](https://nodejs.org/) 18+
- A running Kubernetes cluster with `kubectl` configured (e.g., Docker Desktop, kind, EKS, GKE, AKS)
- `kubectl` access to the cluster

## Deploy

### 1. Install dependencies

```bash
npm install
```

### 2. Compile TypeScript

```bash
npm run build
```

### 3. Create a Pulumi stack

```bash
pulumi stack init dev
```

### 4. Set the Grafana admin password (required)

> **This step is mandatory.** The password is not stored in the repository. Deployment will fail without it.

```bash
pulumi config set --secret grafanaAdminPassword "YourSecurePassword123!"
```

The password is stored encrypted in Pulumi state and never written to disk in plaintext.

### 5. (Optional) Adjust configuration

```bash
# Use NodePort instead of LoadBalancer (for bare-metal / local clusters)
pulumi config set grafanaServiceType NodePort

# Change replica counts
pulumi config set redisReplicaCount 1
pulumi config set frontendReplicaCount 2

# Disable the pre-built Grafana dashboard
pulumi config set enableDashboard false
```

### 6. Deploy

```bash
pulumi up
```

The first deployment takes **5–10 minutes** — Helm downloads the chart and Kubernetes pulls container images. Subsequent updates are faster.

---

## Stack Outputs

After `pulumi up` completes:

| Output | Description |
|---|---|
| `guestbookUrl` | Public URL for the Guestbook app |
| `grafanaUrl` | Grafana dashboard URL |
| `grafanaAdminUser` | Grafana login username (`admin`) |
| `grafanaAdminPassword` | Grafana login password (secret) |
| `guestbookNamespace` | Kubernetes namespace for the app |
| `monitoringNamespace` | Kubernetes namespace for monitoring |
| `prometheusAccessNote` | How to port-forward Prometheus locally |
| `metricsVerificationNote` | How to verify scraping is working |

View outputs at any time:

```bash
pulumi stack output
# To view the secret password:
pulumi stack output grafanaAdminPassword --show-secrets
```

---

## Grafana Access

```bash
# Get the Grafana URL
pulumi stack output grafanaUrl

# Get the admin password
pulumi stack output grafanaAdminPassword --show-secrets
```

Login at `http://<GRAFANA_URL>` with:
- **Username:** `admin`
- **Password:** the value from the command above

### NodePort fallback

If your cluster doesn't support LoadBalancer services (e.g., bare-metal, kind, Docker Desktop without a load-balancer):

```bash
pulumi config set grafanaServiceType NodePort
pulumi up
kubectl get svc kube-prometheus-stack-grafana -n monitoring
# Access via http://<node-ip>:<nodePort>
```

---

## Verify Guestbook Metrics Are Being Scraped

### Method 1 — Prometheus Targets page

```bash
kubectl port-forward svc/kube-prometheus-stack-prometheus 9090:9090 -n monitoring
```

Open [http://localhost:9090/targets](http://localhost:9090/targets) and look for a target named **`guestbook-frontend`** in the **UP** state.

### Method 2 — PromQL query

In the Prometheus UI or Grafana Explore, run:

```promql
rate(apache_accesses_total{namespace="guestbook"}[5m])
```

You should see one time series per frontend pod.

### Method 3 — curl the exporter directly

```bash
# Pick any frontend pod
POD=$(kubectl get pods -n guestbook -l app=guestbook -o jsonpath='{.items[0].metadata.name}')

# Hit the apache-exporter metrics endpoint
kubectl exec -n guestbook $POD -c apache-exporter -- wget -qO- http://localhost:9117/metrics | grep apache_accesses
```

### Method 4 — Check the ServiceMonitor

```bash
kubectl get servicemonitor guestbook-frontend -n monitoring -o yaml
```

Confirm the `endpoints[0].port` is `metrics` and `namespaceSelector` points to `guestbook`.

---

## Grafana Dashboard

A pre-built dashboard named **"Guestbook Monitoring"** is automatically imported via a Grafana sidecar. It includes:

| Panel | Metric |
|---|---|
| Frontend Request Rate | `rate(apache_accesses_total[5m])` per pod |
| Apache Workers | Busy vs. idle worker count |
| Frontend CPU Usage | `container_cpu_usage_seconds_total` |
| Frontend Memory | `container_memory_working_set_bytes` |
| Total Request Rate | Aggregate across all pods |
| Frontend Pods Running | Live pod count |

Navigate to **Dashboards → Guestbook Monitoring** in Grafana.

---

## Project Structure

```
.
├── Pulumi.yaml                 # Project metadata
├── Pulumi.dev.yaml             # Stack configuration defaults
├── package.json
├── tsconfig.json
├── dashboards/
│   └── guestbook.json          # Grafana dashboard JSON (auto-imported)
└── src/
    ├── index.ts                # Entry point + stack outputs
    ├── config.ts               # Centralized configuration
    ├── redis.ts                # Redis master + replica
    ├── frontend.ts             # Guestbook frontend + apache-exporter sidecar
    ├── monitoring.ts           # kube-prometheus-stack Helm release
    ├── servicemonitor.ts       # Prometheus ServiceMonitor CRD
    └── dashboards.ts           # Grafana dashboard ConfigMap
```

## Tear Down

```bash
pulumi destroy
```

This removes all Kubernetes resources created by this stack, including both namespaces.
