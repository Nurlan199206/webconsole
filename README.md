# Kubernetes Web Console

A web UI for managing a Kubernetes cluster, in the spirit of the OpenShift Console: Go backend, React frontend, sign-in with a token or LDAP.

## Demo

[![Demo of the console: pods, metrics, YAML, terminal, nodes](images/demo.gif)](https://nurlan199206.github.io/webconsole/#demo)

The full walkthrough (97 seconds, 2 MB) is on the [project site](https://nurlan199206.github.io/webconsole/#demo).

## Screenshots

### Overview

![Overview](images/1.png)

### Events

![Events](images/2.png)

### Pod logs

![Pod logs](images/4.png)

<details>
<summary>More screenshots</summary>

**Pods**

![Pods](images/3.png)

**Terminal**

![Terminal](images/5.png)

**YAML editor**

![YAML editor](images/6.png)

**Deployment details**

![Deployment details](images/7.png)

**Nodes**

![Nodes](images/8.png)

**Node utilization**

![Node utilization](images/9.png)

**Pod metrics**

![Pod metrics](images/10.png)

**Login**

![Login](images/11.png)

</details>

## Features

**Sign-in and look**
- Sign-in with an API token or an LDAP account; LDAP is configured in the UI.
- Login page with a dark, slowly shimmering background as in OpenShift, and an optional label in its top left corner
  (`WEBCONSOLE_LOGIN_LABEL`, e.g. `kubernetes-prod`) to tell clusters apart.
- Light and dark theme (neutral grays; in the dark one the cards are lighter than the page), following the system preference until chosen.
- Selectable color of buttons, menu highlights, the Overview and the login page, remembered in the browser.
- Text-only sidebar in dark gray, flush with the content; the selected item is underlined. The Workloads group is
  ordered as in the OpenShift console (Pods, Deployments, StatefulSets, Secrets, ConfigMaps, then CronJobs, Jobs,
  DaemonSets, ReplicaSets, ReplicationControllers, HorizontalPodAutoscalers).

**Overview and metrics**
- Overview: version, nodes, pods, CPU/memory requests and usage, a "Needs attention" card with warnings, the top
  nodes, and status cards with a bar between the label and the count.
- Cluster utilization graphs on the Overview, from Prometheus.
- Live CPU and memory of pods, containers and nodes (needs metrics-server), with small graphs of the last hour in the
  pod and node lists (needs Prometheus), lined up in one column.
- Utilization graphs like in the OpenShift console, from Prometheus: nodes (CPU, memory, filesystem, network,
  pod count) and a Metrics tab of pods (CPU, memory, filesystem, network).
- A Metrics tab of a Deployment, StatefulSet or DaemonSet (the sum over its pods).
- Node page: system info above the details card and a search in its Pods tab.

**Projects and lists**
- Project picker as in OpenShift: search, favorite projects marked with a star and shown first.
- Projects (namespaces), workloads, networking, storage, configuration, nodes, RBAC, CRDs and their objects.
- OpenShift Routes in the Networking section.
- Lists are kept current by a watch (see below) and filtered by name.
- Event types have their own icons: a triangle for Warning, an info mark for Normal.
- Column management in every list (like the OpenShift console): show, hide, drag headers to reorder, drag their edges to resize;
  remembered in the browser.

**Workloads**
- Pod list: tick rows (or all of them) and use the **Actions** menu in the top right to restart or delete the selected
  pods; restart deletes them so that their controllers recreate them, and pods without a controller are skipped.
- View and edit YAML (colored like the OpenShift console), create from YAML (multiple documents), delete.
- Scale, restart, cordon/uncordon, suspend and manually run CronJobs.
- Pod count with ▲ ▼ arrows on the page of a Deployment, StatefulSet or ReplicaSet.
- Deployment actions as in the OpenShift console (autoscaler, disruption budget, storage, update strategy,
  resource limits, health checks, labels, annotations) and ReplicaSets and Environment tabs.
- Environment variables of StatefulSets and DaemonSets are edited the same way; variables taken from a field or a
  secret are framed. Pod environment variables (read only).

**Logs and terminal**
- Pod logs with line numbers and a "Resume stream" button (follow, previous; white on black, six color pairs to choose from).
- Search in the log with highlighting, "next/previous match" and Ctrl+F.
- A followed log streams smoothly, never drops lines and reconnects by itself when the kubelet closes it or the log
  rotates, continuing after the last line shown; a keep-alive holds quiet streams open behind proxies.
- Scrolling up freezes the view and counts the new lines below.
- A terminal in the container; pasted text arrives without bracketed-paste markers.
- Port forwarding from a pod to a local port (off by default, see below).

Lists are kept current by a watch (changes arrive at once); where the user may not watch, or the watch fails, they are
re-read every 5 s. A page with a list holds one open connection for the watch (see HTTPS below).
JSON replies are gzipped. The log view keeps the last 10 000 lines (or 1 MB); lines keep their numbers.

With several users prefer HTTPS: browsers then use HTTP/2, while plain HTTP allows only six connections per
address, which several tabs with followed logs can exhaust.

## Compatibility

**Only Kubernetes 1.34 (k3s v1.34.1) has been tested.** The other rows are inferred from the API versions the
console uses; they are expectations, not test results.

| Kubernetes | Status | Limitations |
|---|---|---|
| newer than 1.34 | expected to work, not tested | — |
| 1.34 | **tested** | — |
| 1.28 – 1.33 | expected to work, not tested | — |
| 1.23 – 1.27 | expected to work, not tested | no `SelfSubjectReview` v1: token sign-in takes a fallback path and shows "token user" instead of the user name |
| 1.21 – 1.22 | partial, not tested | as above; the HorizontalPodAutoscalers page fails (`autoscaling/v2`) |
| older than 1.21 | not supported | several pages and the deployment manifests rely on newer APIs |

| Component | Requirement |
|---|---|
| CPU and memory metrics | [metrics-server](https://github.com/kubernetes-sigs/metrics-server); without it the values show "—" |
| Graphs of nodes and pods | Prometheus with node-exporter and the kubelet's cAdvisor metrics (see below) |
| LDAP sign-in | impersonation rights, see `deploy/ldap-impersonation.yaml` |
| `kubectl create token` | Kubernetes and kubectl 1.24+ |
| Distributions | tested on k3s only; kubeadm, RKE2, EKS, GKE, AKS and OpenShift are not tested. of the OpenShift-specific objects only Route has a page (checked with a stand-in CRD, not on OpenShift); DeploymentConfig has none |
| Browsers | tested in Chromium only; Chrome/Edge 111+, Firefox 113+ and Safari 16.4+ are expected to work |

## Quick start

Only Docker is required:

```bash
make docker

# API server address and CA from the current kubeconfig
kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > ca.crt
API=$(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}')

docker run --rm --network host -v "$PWD/ca.crt:/ca.crt:ro" -v webconsole-data:/data webconsole:latest \
  -listen 127.0.0.1:9000 -api-server "$API" -ca-file /ca.crt
```

Open http://127.0.0.1:9000 and paste a token:

```bash
kubectl create namespace webconsole
kubectl apply -f deploy/admin-user.yaml   # test cluster-admin; or use your own ServiceAccount
kubectl -n webconsole create token console-admin --duration=8h
```

## Deploying in the cluster

The shortest way is `deploy/deployment.yaml` with `deploy/service.yaml`: token sign-in only, no volumes.
The full installation, with LDAP and a persistent volume:

```bash
docker build -t <registry>/webconsole:0.2.0 . && docker push <registry>/webconsole:0.2.0
# set this image in deploy/webconsole.yaml
kubectl apply -f deploy/webconsole.yaml
kubectl apply -f deploy/ldap-impersonation.yaml   # only for LDAP sign-in
kubectl -n webconsole port-forward svc/webconsole 9000:9000
```

Over a network use HTTPS only (Ingress with TLS and `WEBCONSOLE_SECURE_COOKIE=true`, or `-tls-cert`/`-tls-key`).
An Ingress must pass the original `Host` header and support WebSocket.

### Behind nginx

See [`nginx/webconsole.conf`](nginx/webconsole.conf): TLS, WebSocket and unbuffered logs. The console must be
served from the root of a (sub)domain; a sub-URL is not supported.

## Port forwarding

Start the console with `-port-forward`. The Port forward tab of a pod then opens a port on **127.0.0.1 of the host that
runs the console** and carries every connection to it to a port of the pod, as `kubectl port-forward` does.
It is meant for a console running on your own machine: in a container or a cluster the port is not reachable from
outside, and anybody on the host can use an open port without signing in. The user needs the right to `create`
`pods/portforward`; forwards close when stopped, on sign-out or when the session ends (at most 10 per session).
The API server must support port forwarding over WebSocket (Kubernetes 1.31+; tested on 1.34).

## Graphs (Prometheus)

Start the console with the address of Prometheus, for example
`-prometheus-url http://prometheus-operated.monitoring:9090`. If it needs a token and its own CA (as the Thanos
querier of OpenShift does), add `-prometheus-token-file` and `-prometheus-ca-file`.

Prometheus does not check Kubernetes permissions, so the browser cannot send queries: the console shows the graphs of
a node, pod or workload only to users who may `get` it (a workload also needs `list` of its pods), and the small graphs
of the pod and node lists to users who may `list` them; it runs its own fixed queries. The node graphs need node-exporter
(`node_uname_info` must carry the node's host name); the pod graphs need the cAdvisor metrics. With containerd
(k3s) cAdvisor reports no filesystem usage of containers, so that graph stays empty.

For a test cluster without Prometheus: `kubectl apply -f deploy/prometheus-test.yaml`
(then `-prometheus-url http://prometheus.monitoring:9090` for a console running in the cluster).

## LDAP

Kubernetes cannot check LDAP passwords itself. The console verifies them against the directory and then calls the API
with its own service account, [impersonating](https://kubernetes.io/docs/reference/access-authn-authz/authentication/#user-impersonation)
the user as `ldap:<username>` with groups `ldap:<group>`.

1. Give the console an impersonation token: in the cluster apply `deploy/ldap-impersonation.yaml`;
   outside it, pass `-impersonator-token-file` with a token of a ServiceAccount bound to that ClusterRole.
2. Log in with a token that has full cluster rights and open **Administration → LDAP authentication**.
3. Fill in the server, use **Test connection**, enable and save.
4. Grant rights with RBAC (LDAP users have none by default):

```bash
kubectl create clusterrolebinding ldap-admins --clusterrole=cluster-admin --group=ldap:k8s-admins
kubectl -n demo create rolebinding ldap-devs --clusterrole=edit --group=ldap:developers
```

Settings are stored in `<data-dir>/ldap.json` (mode 0600). The bind password is stored there **unencrypted**.

## Development (Go 1.27+, Node 24+)

```bash
make run-backend API=https://<api>:6443 CA=ca.crt
make run-frontend   # http://localhost:5173
make test
make test-ldap      # needs Docker
make e2e            # smoke tests in a browser against a running console and a cluster
```

`make e2e` needs `E2E_URL` (the console) and `E2E_TOKEN` (a token with cluster-admin rights), for example
`E2E_URL=http://127.0.0.1:9000 E2E_TOKEN=$(kubectl -n webconsole create token console-admin) make e2e`.
It creates the project `e2e-smoke` with a Deployment, signs in, filters a list (and checks that a new pod appears
without a reload), opens YAML, changes the pod count, opens the Metrics tab, searches the log, forwards a port, and then
deletes the project. The first run needs `npx playwright install chromium`.

## Options

| Flag | Environment variable | Default |
|---|---|---|
| `-listen` | `WEBCONSOLE_LISTEN` | `127.0.0.1:9000` (`0.0.0.0:9000` in the image) |
| `-api-server` | `WEBCONSOLE_API_SERVER` | auto-detected in cluster |
| `-ca-file` | `WEBCONSOLE_CA_FILE` | cluster CA / system roots |
| `-insecure-skip-tls-verify` | `WEBCONSOLE_INSECURE_SKIP_TLS_VERIFY` | `false` |
| `-tls-cert`, `-tls-key` | `WEBCONSOLE_TLS_CERT`, `WEBCONSOLE_TLS_KEY` | no TLS |
| `-secure-cookie` | `WEBCONSOLE_SECURE_COOKIE` | `false` (`true` with `-tls-cert`) |
| `-cluster-name` | `WEBCONSOLE_CLUSTER_NAME` | `kubernetes` |
| `-login-label` | `WEBCONSOLE_LOGIN_LABEL` | none (text in the top left corner of the login page, e.g. `kubernetes-prod`) |
| `-data-dir` | `WEBCONSOLE_DATA_DIR` | `data` (`/data` in the image) |
| — | `TZ` | UTC in the image; e.g. `Asia/Almaty` sets the time zone of the console's own log (zone data is built in) |
| `-impersonator-token-file` | `WEBCONSOLE_IMPERSONATOR_TOKEN_FILE` | none (LDAP sign-in unavailable) |
| `-port-forward` | `WEBCONSOLE_PORT_FORWARD` | `false` |
| `-prometheus-url` | `WEBCONSOLE_PROMETHEUS_URL` | none (no graphs) |
| `-prometheus-token-file` | `WEBCONSOLE_PROMETHEUS_TOKEN_FILE` | none |
| `-prometheus-ca-file` | `WEBCONSOLE_PROMETHEUS_CA_FILE` | system roots |
| `-session-ttl` | — | `12h` |
| `-idle-timeout` | — | `2h` (an open tab polls the API and keeps the session alive) |

## Security

- Tokens stay in backend memory; the browser holds a random session ID in an `HttpOnly`, `SameSite=Strict` cookie.
- Mutating requests and WebSockets are checked by `Origin` (CSRF, CSWSH).
- `Impersonate-*` and `Authorization` headers from the browser never reach the cluster.
- LDAP identities are always prefixed with `ldap:`; empty passwords are rejected; failed attempts are rate limited
  (5 per user and 30 per client address in 5 minutes; behind a proxy all users share its address).
- Only users with full cluster rights can read or change LDAP settings.
- A disabled or removed LDAP account keeps an existing session until it expires (up to `-session-ttl`).
- The `proxy` subresource of pods, services and nodes is blocked; API responses carry a `sandbox` CSP.
- Sessions are lost when the console restarts.

The Kubernetes logo is a trademark of The Linux Foundation.

## Layout

```
backend/   Go: sessions, LDAP, API proxy, SPA hosting
frontend/  React + TypeScript + Vite
deploy/    Kubernetes manifests and test LDAP data
nginx/     example reverse proxy configuration
```
