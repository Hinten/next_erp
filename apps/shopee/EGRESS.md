# Shopee static egress — runbook (#1531)

Shopee shows buyer names, CPFs and addresses unmasked only to calls from IPs the
app has declared. This runbook gives every Shopee Open Platform call made by
this repo one fixed outbound IPv4. **A human runs every command here** — never
an agent (root `CLAUDE.md` rule 8). Nothing below touches Firestore data.

## What Shopee requires

Checked on open.shopee.com on 2026-12-13, through
`.master_plans/shopee/shopee-doc.mjs`:

- **"PII Necessity Declaration"** replaced the old "IP Address Whitelist" on
  2026-10-16 (announcements 1594, 1596). Console: **App List → the app → Go
  Live / Edit → PII Necessity Declaration → "Does this App require buyer PII
  access?"** ON, then declare the IPs, then Submit (guides 718 and 742). Apps
  that had the whitelist enabled were switched ON automatically.
- ⚠️ **ON means Shopee refuses EVERY OpenAPI call from an undeclared IP** — not
  only the PII endpoints. OAuth exchange, token refresh, publish, stock and
  price are refused too, so every call this repo makes needs the fixed IP, from
  both surfaces (the App Hosting backend and the `shopee` functions codebase).
- Accepted entries (announcement 1591, 2026-10-16): a static IPv4, or a CIDR
  from **/24 to /32**, **at most 3 CIDR ranges**, one entry per line. IPv6,
  wildcards and start–end ranges are refused.
- Brazil needs **no** penetration-test report: guide 718 lists that
  requirement only for TH, MY, SG, VN, PH and CNCB/HKCB.

So Google's published ranges are no way out: us-central1 alone is millions of
addresses, rotating, and shared by every Google Cloud customer. Three /24
ranges hold 768.

## The design

```
App Hosting backend `shopee` ─┐  Direct VPC egress, PRIVATE_RANGES_ONLY
20 functions (codebase shopee)┘  (only RFC 1918 destinations enter the VPC)
        │
        │  subnet shopee-egress-run 10.8.0.0/22
        ▼
tinyproxy on an e2-micro, 10.8.4.2:3128   (subnet shopee-egress-proxy 10.8.4.0/28)
        │  CONNECT openplatform.shopee.com.br:443 only; TLS stays end to end
        ▼
reserved static external IPv4  ──►  Shopee (declared in the console)
```

- The code picks the proxy **per call**: `shopeeConfig().fetch`
  (`lib/shopee/core/egressoShopee.ts`) routes only the Shopee clients through
  `SHOPEE_EGRESS_PROXY_URL`. Firestore, Secret Manager and Cloud Tasks keep
  their direct path. `@delfrance/integrations-shopee` makes `fetch` a required
  config field, so a client built without a transport does not compile.
- **App Hosting** gets `runConfig.vpcAccess` and the proxy URL from
  `apphosting.production.yaml`, which applies only when the backend's
  Environment name is `production`.
- **Functions** get the same three values at build time
  (`SHOPEE_EGRESS_PROXY_URL`, `SHOPEE_VPC_NETWORK`, `SHOPEE_VPC_SUBNET`):
  `build.mjs` inlines them and refuses one or two without the third, and
  `functions/src/options.ts` turns the network and subnet into
  `setGlobalOptions({ networkInterface, vpcEgress: 'PRIVATE_RANGES_ONLY' })`.
- Unset everywhere = OFF. Staging stays OFF: its sandbox test app declares no
  IP.

## Cost (us-central1, USD per month)

| Item                                          | Price                                                                                          | This setup                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| e2-micro VM                                   | Free tier: 1 per **billing account**, in us-west1/us-central1/us-east1                         | $0, else ≈ $6.11                                                      |
| 10 GB pd-standard boot disk                   | Free tier: 30 GB-months                                                                        | $0, else $0.40                                                        |
| Static external IPv4 attached to a running VM | $0.005/h, not in the free tier                                                                 | **$3.65**                                                             |
| Internet egress                               | First 1 GB/month free from North America; then up to $0.19/GiB (Premium, Iowa → South America) | ≈ $0 (requests are small JSON; a mass photo publish is the exception) |
| Direct VPC egress                             | No connector instances to pay for                                                              | $0                                                                    |

**≈ $3.65/month** while the free e2-micro is available on the billing
account; ≈ $10.20 if another project already uses it. ⚠️ A reserved IP that is
**not attached** costs $0.01/h (≈ $7.30) — attach it at once or delete it.

Rejected: Cloud NAT + `ALL_TRAFFIC` (≈ $4.70–36/month, and Cloud Run warns of
30 s+ cold starts with Direct VPC egress through Cloud NAT while Shopee waits
~3 s for a push ack); a Serverless VPC Access connector + NAT (the connector
alone is ≥ 2 VMs, ≥ $17.92); IPv6 (free, but Shopee refuses it).

## Step 0 — check the Shopee console FIRST

Open the app's **PII Necessity Declaration**. If it is ON with only the legacy
project's IPs, **every call from the new project is refused right now** — not
masked, refused. Until step 8 you can either:

- turn it **OFF**: everything works again, with masked buyer data; or
- keep it ON and finish steps 1–8 quickly.

Orders imported while masked need a re-import (step 9).

## Steps 1–4 — the infrastructure (PowerShell, from the repo root)

```powershell
$PROJECT = 'production-veste-france'; $REGION = 'us-central1'; $ZONE = 'us-central1-a'
```

1. APIs, network and subnets:

```powershell
gcloud services enable compute.googleapis.com iap.googleapis.com --project=$PROJECT
```

```powershell
gcloud compute networks create shopee-egress --subnet-mode=custom --project=$PROJECT
```

```powershell
gcloud compute networks subnets create shopee-egress-run --network=shopee-egress --region=$REGION --range=10.8.0.0/22 --project=$PROJECT
```

```powershell
gcloud compute networks subnets create shopee-egress-proxy --network=shopee-egress --region=$REGION --range=10.8.4.0/28 --project=$PROJECT
```

`shopee-egress-run` is for Cloud Run only: at most 220 instances (App Hosting
20 + 20 functions × 10), and Cloud Run takes up to 4 addresses per instance
during a rollout, so a /22 (1,020 usable) fits. Grow it later with
`gcloud compute networks subnets expand-ip-range`. The VM sits in its own /28,
so Cloud Run never allocates around it.

2. Firewall — the proxy port from the Cloud Run subnet (and from IAP, for the
   laptop tunnel below), SSH from IAP only:

```powershell
gcloud compute firewall-rules create shopee-egress-allow-proxy --network=shopee-egress --direction=INGRESS --action=ALLOW --rules=tcp:3128 --source-ranges=10.8.0.0/22,35.235.240.0/20 --target-tags=shopee-proxy --project=$PROJECT
```

```powershell
gcloud compute firewall-rules create shopee-egress-allow-iap-ssh --network=shopee-egress --direction=INGRESS --action=ALLOW --rules=tcp:22 --source-ranges=35.235.240.0/20 --target-tags=shopee-proxy --project=$PROJECT
```

3. The static IP — the address you will declare at Shopee:

```powershell
gcloud compute addresses create shopee-egress-ip --region=$REGION --project=$PROJECT
```

4. The proxy VM (`infra/egress-proxy-startup.sh` installs and configures
   tinyproxy on every boot):

```powershell
gcloud compute instances create shopee-egress-proxy --zone=$ZONE --machine-type=e2-micro --subnet=shopee-egress-proxy --private-network-ip=10.8.4.2 --address=shopee-egress-ip --image-family=debian-12 --image-project=debian-cloud --boot-disk-type=pd-standard --boot-disk-size=10GB --tags=shopee-proxy --no-service-account --no-scopes --shielded-secure-boot --metadata-from-file=startup-script=apps/shopee/infra/egress-proxy-startup.sh --project=$PROJECT
```

`--no-service-account --no-scopes`: the VM calls no Google API, so it holds no
credential worth stealing.

## Step 5 — check the proxy

```powershell
gcloud compute addresses describe shopee-egress-ip --region=$REGION --format="value(address,status)" --project=$PROJECT
```

Expect the IP and `IN_USE`. Write the IP down: it is what Shopee gets in step 8.

```powershell
gcloud compute ssh shopee-egress-proxy --zone=$ZONE --tunnel-through-iap --project=$PROJECT
```

Then, on the VM:

```bash
systemctl is-active tinyproxy                       # active
# 200 = the tunnel to Shopee opens (Shopee's own answer to an unsigned call does not matter)
curl -sS -o /dev/null -w '%{http_connect}\n' -x http://127.0.0.1:3128 https://openplatform.shopee.com.br/api/v2/public/get_shops_by_partner
# 403 = any other host is refused (the default-deny filter works)
curl -sS -o /dev/null -w '%{http_connect}\n' -x http://127.0.0.1:3128 https://www.google.com
sudo tail -n 20 /var/log/tinyproxy/tinyproxy.log
```

## Step 6 — the functions

Deploy exactly as `functions/DEPLOY.md` says, with three more variables in the
same shell:

```powershell
$env:SHOPEE_EGRESS_PROXY_URL = 'http://10.8.4.2:3128'; $env:SHOPEE_VPC_NETWORK = 'shopee-egress'; $env:SHOPEE_VPC_SUBNET = 'shopee-egress-run'
```

```powershell
node tools/deploy-env/preflight.mjs shopee
```

The table must show the three values. Then run DEPLOY.md's
`firebase deploy --only functions:shopee`. Check one function:

```powershell
gcloud run services describe processshopeenotification --region=$REGION --format="yaml(spec.template.metadata.annotations)" --project=$PROJECT
```

Expect `run.googleapis.com/network-interfaces` naming `shopee-egress` /
`shopee-egress-run`, and `run.googleapis.com/vpc-access-egress:
private-ranges-only`.

## Step 7 — App Hosting

Firebase console → App Hosting → `shopee` → Settings → Environment →
Environment name = **`production`**, then start a new rollout. Check:

```powershell
gcloud run services describe shopee --region=$REGION --format="yaml(spec.template.metadata.annotations,spec.template.spec.containers[0].env)" --project=$PROJECT
```

Expect the same two annotations and `SHOPEE_EGRESS_PROXY_URL`. Then open a
Shopee conta in the ERP (the conta route calls `get_shops_by_partner`): it must
load, and the VM's tinyproxy log must show a `CONNECT
openplatform.shopee.com.br:443` from a `10.8.0.x` address.

## Step 8 — the Shopee console

In the PII Necessity Declaration, add the IP from step 5 (alone on its line,
or as `<ip>/32`), switch it ON and Submit. Remove the legacy project's IPs once
the legacy app is off. Check: import a recent order and confirm the name and
address carry no `*` (the pedido's `capturaComprador` diary names the verdict
per field).

## Step 9 — re-import masked orders

Buyer capture is fill-once per field, inside Shopee's unmask window, and is
re-derived on every delivery. So an order imported while masked fills in on its
next import: re-drive it with the `importar-pedido` route or the
`importar:pedido` CLI (`scripts/README.md`), soon, while Shopee still unmasks
it.

## Laptop CLIs

Once the declaration is ON, a CLI on a laptop is refused like any other
undeclared IP. Tunnel to the proxy through IAP and point the CLI at it:

```powershell
gcloud compute start-iap-tunnel shopee-egress-proxy 3128 --local-host-port=localhost:3128 --zone=$ZONE --project=$PROJECT
```

and set `SHOPEE_EGRESS_PROXY_URL=http://localhost:3128` in that CLI's
environment. ⚠️ `capturar:pedido` builds its own transport and ignores it.

## Operations

- **One VM is a single point of failure.** While it is down every Shopee call
  fails: pushes wait in the Cloud Tasks retry ladder and the 30-minute
  reprocess sweep; the sweeps retry on their next tick. Compute Engine restarts
  a crashed VM and live-migrates it for maintenance (the e2 default).
- The Debian 12 image applies security updates through `unattended-upgrades`.
- Logs: `/var/log/tinyproxy/tinyproxy.log` on the VM (host and port only — TLS
  hides everything else).
- To change the proxy's config, edit `infra/egress-proxy-startup.sh`, upload
  it and reboot the VM:

```powershell
gcloud compute instances add-metadata shopee-egress-proxy --zone=$ZONE --metadata-from-file=startup-script=apps/shopee/infra/egress-proxy-startup.sh --project=$PROJECT
```

```powershell
gcloud compute instances reset shopee-egress-proxy --zone=$ZONE --project=$PROJECT
```

## Rollback and teardown

- Turn the egress OFF: deploy the functions with the three variables unset,
  clear the App Hosting Environment name and roll out, and switch the
  declaration OFF at Shopee (buyer data is masked again).
- Delete the VM **and** the IP together (an unattached IP is billed at double
  rate):

```powershell
gcloud compute instances delete shopee-egress-proxy --zone=$ZONE --project=$PROJECT
```

```powershell
gcloud compute addresses delete shopee-egress-ip --region=$REGION --project=$PROJECT
```

## Not verified yet

Read these back after the first rollout instead of trusting them:

- That App Hosting merges `runConfig.vpcAccess` from
  `apphosting.production.yaml` (its docs show a per-key `runConfig` merge, not
  this key). Step 7's `gcloud run services describe` is the check.
- That no extra IAM grant is needed for a same-project subnet. If a deploy
  fails with a subnet permission error, grant `roles/compute.networkUser` on
  the subnet to the service agent the error names.
- That tinyproxy's host filter also applies to `CONNECT`. Step 5's second
  `curl` is the check.
