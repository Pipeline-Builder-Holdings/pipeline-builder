// GENERATED FROM docs/aws-deployment.md — DO NOT EDIT.
// Regenerate: npm run generate:help  (see frontend/scripts/generate-help.mjs)
// SOURCE-SHA256: 4d06071f9800426afb5162f7d9a266b866bab66e7d0dc647555d4d951bfc41e2
// SPDX-License-Identifier: Apache-2.0
import { Server } from 'lucide-react';
import type { HelpTopic } from '../types';

export const deploymentTopic: HelpTopic = {
  "icon": Server,
  "id": "deployment",
  "title": "Deployment",
  "description": "Install with the pipeline-manager CLI, plus Local, Minikube, and AWS guides",
  "sections": [
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "Two targets: EC2 (a single Minikube instance) or EKS (managed Kubernetes, Auto Mode)."
        }
      ],
      "anchor": "aws-deployment"
    },
    {
      "id": "highlights",
      "title": "Highlights",
      "blocks": [
        {
          "type": "list",
          "items": [
            "A domain and a public Route 53 zone are always required. Both targets front the workload with an ALB terminating TLS using a DNS-validated ACM cert.",
            "Compute is always in private subnets. \"Public\" and \"private\" describe the ALB, not the workload.",
            "Private mode is the default, and its URL resolves only inside the VPC.",
            "infra provision is the recommended entry point, wrapping the bin/setup.sh scripts that remain the source of truth.",
            "The cert validates mid-deploy. The stack reaching CREATE_COMPLETE is not the same as the platform being reachable.",
            "Observability is the native /dashboard/observability page, seeded at cold start as system-org public dashboards — not a separate tool to stand up.",
            "Panels you can't see are hidden, not empty. Fleet-wide queries render only for system admins, and a dashboard with no visible panel disappears.",
            "Post-deploy steps are not optional on AWS — storing the service credentials and wiring event reporting are what make pipelines and analytics work."
          ]
        }
      ],
      "anchor": "highlights"
    },
    {
      "id": "overview",
      "title": "Overview",
      "blocks": [
        {
          "type": "text",
          "content": "This guide is for operators standing up Pipeline Builder on AWS. It covers both targets in either public (internet-facing ALB) or private (internal ALB, the default) mode, plus email via SES, platform initialization, execution reporting and drift detection."
        },
        {
          "type": "text",
          "content": "Both targets deploy the full stack: app services, databases, observability (Prometheus + Loki, surfaced in-app) and admin tools."
        },
        {
          "type": "text",
          "content": "What you get for observability"
        },
        {
          "type": "text",
          "content": "Five dashboards — Platform Overview, Plugin Builds, Queue Health, Registry Activity, Audit Activity — are seeded into the database at ops-center cold start as public rows owned by the system org (org_id = the configured SYSTEM_ORG_ID, default 000000000000000000000001), so they appear automatically for any logged-in org at /dashboard/observability/<id>."
        },
        {
          "type": "table",
          "headers": [
            "Who",
            "Sees"
          ],
          "rows": [
            [
              "Org member",
              "Plugin Builds, and the org-scoped part of Platform Overview"
            ],
            [
              "Org admin",
              "The above plus Audit Activity, reading the MongoDB audit trail scoped to their org"
            ],
            [
              "System admin",
              "Everything, including Queue Health and Registry Activity"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Panels backed by fleet-wide queries are shown only to system admins, and a dashboard with no panel the caller can render is hidden entirely. Audit Activity also has a dedicated page at /dashboard/observability/audit-activity."
        }
      ],
      "anchor": "overview",
      "subAnchors": [
        "what-you-get-for-observability"
      ]
    },
    {
      "id": "how-it-works",
      "title": "How it works",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Pick a target and a mode — EC2 or EKS; public or private. Both need --domain and --hosted-zone-id.",
            "Provision. pipeline-manager infra provision is recommended; bin/setup.sh or raw CloudFormation work too. It requests a DNS-validated ACM cert and fronts the private compute with an ALB.",
            "The cert validates mid-deploy, then instances or pods pass health checks a few minutes later.",
            "The URL is https://<your-domain> — publicly resolvable in public mode, in-VPC only in private mode.",
            "Initialization registers the first admin and, with the right flags, loads the plugin, compliance and sample catalogs.",
            "Post-deploy wiring makes AWS-specific things work — the stored service credentials and the EventBridge reporting path.",
            "Execution events flow back to the reporting service, which is what fills the Reports page and DORA."
          ]
        }
      ],
      "anchor": "how-it-works"
    },
    {
      "id": "configuration",
      "title": "Configuration",
      "blocks": [
        {
          "type": "list",
          "items": [
            "Have a domain in a public Route 53 hosted zone. Without it there is no cert and no deployment.",
            "Choose the mode. Private (default) puts the ALB inside the VPC; public makes it internet-facing. See Deployment modes.",
            "Provision with infra provision, or the target's bin/setup.sh. Use infra provision --json first to see what will happen.",
            "Decide about email. --email is the default on both AWS targets and provisions the whole SES path; --no-email opts out. See Email (SES).",
            "Complete the post-deploy steps — they are not optional: store the four service credentials, then deploy the EventBridge reporting infrastructure.",
            "Verify at the access points. The admin consoles are on by default on AWS (ADMIN_CONSOLES_ENABLED=true) and each sits behind its own permission plus the system org and an AAL2 session; set the flag false to make all five 404 instead.",
            "Wire a backup before you need one — nothing is scheduled by default. See Deploy Operations."
          ]
        }
      ],
      "anchor": "configuration"
    },
    {
      "id": "table-of-contents",
      "title": "Table of Contents",
      "blocks": [
        {
          "type": "list",
          "items": [
            "AI-assisted install (infra provision) -- The recommended way to install the platform",
            "Deployment modes -- Public vs private, and what each changes",
            "Public deployment (quickstart) -- Internet-facing install, EC2 or EKS",
            "Private deployment (quickstart) -- Inside-AWS-only install, EC2 or EKS",
            "EC2 -- Single Minikube instance (dev/staging, ~$610-680/mo at the default m5.4xlarge)",
            "EKS -- Managed Kubernetes, EKS Auto Mode (production, ~$850-950/mo measured)",
            "Email (SES) -- Transactional email (provisioned by default; --no-email to skip)",
            "Post-Deploy Steps -- Platform init, credentials, EventBridge reporting",
            "Drift Detection (audit stacks) -- Reconcile registry vs live CloudFormation",
            "Cross-account connector -- the only way pipelines run: one connector per AWS account per org, with no platform access to them",
            "The Account connectors page -- the one place a connector is viewed and managed",
            "Deploying a pipeline through a connector -- --deploy: the dashboard deploys a new pipeline into the connector's account",
            "Report API Endpoints -- Execution and plugin analytics",
            "Access Points -- Service URLs after deployment",
            "File Structure -- Deployment file layout",
            "Troubleshooting -- Common issues and fixes"
          ]
        },
        {
          "type": "table",
          "headers": [
            "",
            "EC2",
            "EKS"
          ],
          "rows": [
            [
              "Runtime",
              "Minikube on EC2",
              "EKS Auto Mode (Karpenter-scaled EC2 nodes)"
            ],
            [
              "Infra",
              "1 CloudFormation stack",
              "eksctl cluster + Kubernetes manifests"
            ],
            [
              "TLS",
              "ACM cert at the ALB",
              "ACM cert at the ALB Ingress"
            ],
            [
              "Public surface",
              "ALB only (instance private)",
              "ALB Ingress only (nodes private)"
            ],
            [
              "Storage",
              "hostPath PVCs on EBS",
              "EBS (RWO) + EFS (RWX) via CSI"
            ],
            [
              "Scaling",
              "Vertical (instance resize)",
              "Horizontal (Karpenter nodes + pod autoscaling)"
            ],
            [
              "Cost",
              "~$610-680/mo at the default m5.4xlarge; ~$145-215 on t3.xlarge",
              "~$850-950/mo measured, 24/7"
            ],
            [
              "Best for",
              "Dev/staging",
              "Production"
            ]
          ]
        }
      ],
      "anchor": "table-of-contents"
    },
    {
      "id": "ai-assisted-install-infra-provision",
      "title": "AI-assisted install (infra provision)",
      "blocks": [
        {
          "type": "text",
          "content": "The recommended way to install the platform is pipeline-manager infra provision. It picks the target, runs prerequisite checks (AWS CLI + working credentials for EC2/EKS — plus kubectl, openssl, and envsubst for EKS (eksctl is auto-installed by setup.sh); Docker etc. for local), assembles the exact, validated setup.sh command (secrets masked, missing inputs reported rather than guessed), prints the plan, and then deploys it — gated by confirmation prompts (--yes to auto-accept for CI; --json prints the plan and runs nothing). With an AI key configured it also parses a natural-language goal and diagnoses CloudFormation failures."
        },
        {
          "type": "code",
          "content": "npm install -g @pipeline-builder/pipeline-manager\n\n# Deploy (shows the plan, then confirms; add --yes for non-interactive CI):\npipeline-manager infra provision --target eks \\\n  --domain pipeline.example.com --hosted-zone-id Z123 --ghcr-token ghp_xxx --email\n\n# Inspect the plan as JSON without running anything:\npipeline-manager infra provision --target eks --json \\\n  --domain pipeline.example.com --hosted-zone-id Z123 --ghcr-token ghp_xxx --email\n\n# Or describe the goal (needs an AI key — see Environment Variables):\npipeline-manager infra provision --prompt \"deploy to EKS in us-east-1 with email enabled\"\n\n# Diagnose a failed deploy:\npipeline-manager infra provision --target eks --diagnose ./stack-events.txt",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Always deploys (gated). infra provision checks, assembles, prints the plan, and runs the deploy — it refuses on failed prerequisites or missing inputs, asks for confirmation before deploying (--yes auto-accepts for CI), streams the deploy to your terminal, then verifies /health + /ready on the application URL. On the AWS targets the deploy self-inits (EC2 on first boot; EKS in setup.sh's final phase), so infra provision surfaces it rather than running it separately; on local/minikube infra provision runs init-platform for you. --json is the only non-executing mode — it prints the plan and exits (for tooling)."
        },
        {
          "type": "text",
          "content": "On failure it troubleshoots. It matches known CloudFormation signatures and prints the likely cause + fix — and for a few it can auto-fix and retry (e.g. an existing SES identity → re-run with --skip-ses-identity; an ACM/DNS-propagation timeout → resume). Retries are gated and bounded by --retries <n> (default 1; the scripts are idempotent so a re-run resumes). With an AI key it adds a free-form diagnosis on top. When SES is enabled, a successful deploy prints DKIM/sandbox next-steps."
        },
        {
          "type": "text",
          "content": "Flags: --yes auto-approves (CI), --retries <n> auto-fix/retry budget, --init <mode> controls post-deploy initialization (auto default / manual / skip — see below), --skip-ses-identity for an already-verified SES domain, --stack-name <name> (EC2) / --cluster-name <name> (EKS) to deploy/manage a second environment."
        },
        {
          "type": "text",
          "content": "Init mode (--init <mode>). One flag controls how the platform initializes after deploy:"
        },
        {
          "type": "list",
          "items": [
            "auto (default) — init-platform runs once the platform is up, registering the admin and loading plugins/compliance/samples. On the AWS targets the admin password is never a shared default: the one you supply (EC2's AdminPassword parameter; PLATFORM_PASSWORD / ADMIN_PASSWORD for EKS), else a random one written to a root-only credentials file (/home/minikube/.admin-credentials on the EC2 instance, deploy/aws/eks/.admin-credentials on the machine running EKS setup.sh). local/minikube use the dev default unless PLATFORM_IDENTIFIER / PLATFORM_PASSWORD are exported. The AWS targets self-run it as part of the deploy: EC2 on first boot (UserData → on the box as the minikube user — watch with aws ssm start-session … && sudo tail -f /var/log/user-data.log); EKS in setup.sh's final phase, reaching the cluster over a kubectl port-forward. local/minikube run it from infra provision.",
            "manual — don't init; infra provision surfaces the exact step for you to run yourself (do this to register the admin with credentials you choose, PLATFORM_IDENTIFIER/PLATFORM_PASSWORD).",
            "skip — don't initialize at all (no register, no loads)."
          ]
        },
        {
          "type": "text",
          "content": "Teardown. Add --teardown to remove a deployment. local/minikube stop the stack (on-disk / PVC data persists). EC2 DELETEs its CloudFormation stack and EKS runs bin/shutdown.sh (deletes the cluster, EFS, ACM cert + Route 53 alias) — both irreversible — so the destructive path is gated harder than deploy: you must type the resource id to confirm (a y/N is too easy to fat-finger), and --yes alone does not bypass it — only --force does (for CI). When you pass a custom --stack-name <name> (EC2) or --cluster-name <name> (EKS), the confirmation binds to that name — you type the stack/cluster name, not the target id, so a wrong name can't be confirmed by habit. The region comes from --region / AWS_REGION. As always, bin/shutdown.sh (local/minikube/EKS) and aws cloudformation delete-stack (EC2) can be run directly."
        },
        {
          "type": "code",
          "content": "# Teardown — prints the destroy plan, then prompts (type \"eks\" to confirm):\npipeline-manager infra provision --target eks --teardown",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Bootstrap a fresh machine (--repo). Without a checkout, --repo git-clones the platform repo first and runs from it. The clone is sparse + partial — git clone --filter=blob:none --no-checkout + cone sparse-checkout (git ≥ 2.27; older git falls back to a full clone) — so it materializes only the deploy folders the selected target + options need, not the whole repo (packages/, api/, frontend/, … are never downloaded). The common base is just deploy/bin; each target adds its own folder (deploy/local/docker, deploy/local/minikube — self-contained — deploy/aws/ec2, deploy/aws/eks), and each post-install load adds its folder. Re-syncs are additive (sparse-checkout add), so one --workdir can accumulate multiple targets. Override with --repo <url>, --ref <branch|tag>, --workdir <dir>. (--ref is a branch/tag; arbitrary SHAs may not fetch under the shallow clone.)"
        },
        {
          "type": "text",
          "content": "Post-install steps. After deploy + health, infra provision registers the admin (non-interactive with --admin-email, which sets PLATFORM_IDENTIFIER, and a password from the PLATFORM_PASSWORD env var, --admin-password-stdin or --admin-password; the last warns, as it lands in shell history and ps) and runs opt-in loads — each also pulls its folder into the sparse clone: --with-plugins (build + load plugins; adds deploy/plugins), --with-compliance (deploy/compliance), --with-samples (deploy/samples), or --with-all. Also --build-bootstrap (build-plugin-images.sh --only pipeline-bootstrap), --with-smoke-test (read-only API check), --with-events (EC2/EKS event ingestion — a five-step bundle: four infra store-token runs writing the platform, registry:push, pipeline_registry:write and reporting:ingest service-account keys to Secrets Manager at the pipeline-builder/{orgId}/… pattern, then infra setup-account --no-runner deploying the account connector's reporting part — the EventBridge → SQS → Lambda that reads the ingest key, plus the daily renewal of the stored keys; all pull AWS creds from the standard env / ~/.aws chain, and need PLATFORM_PASSWORD for the step-up each key write requires), and repeatable --post-step \"<cmd>\". The default is register-only (minimal clone); the loads are deterministic + idempotent, so re-running with more options just layers them on. On the AWS targets these loads run deploy-side by default (so infra provision doesn't prompt for them locally) — EC2 on first boot, EKS in setup.sh's final phase over a kubectl port-forward. Pass --init manual to drive them yourself."
        },
        {
          "type": "code",
          "content": "# Fresh box → sparse-clone just deploy/bin + deploy/local/docker, deploy, register, load samples:\npipeline-manager infra provision --target docker --repo --with-samples --yes \\\n  --admin-email admin@acme.com --admin-password 's3cret'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The underlying bin/setup.sh scripts remain the source of truth and can always be run directly — the rest of this guide documents them."
        },
        {
          "type": "text",
          "content": "On EKS, bin/setup.sh runs ten phases and accepts --from-phase / --to-phase / --only-phase, so a re-deploy does not have to re-walk the ~25 minutes of cluster, EFS and ACM work in phases 1-3. bin/startup.sh is the shorthand for phases 4-8 — secrets, IAM, operators, workloads and the Route 53 alias — which is what a config change, a new image tag or an edited manifest actually needs, and it gives EKS the startup.sh the EC2 and minikube targets already have. It does not run init-platform.sh or the smoke checks; both are separate scripts and neither follows from re-applying config."
        }
      ],
      "anchor": "ai-assisted-install-infra-provision"
    },
    {
      "id": "service-mesh-istio-ambient",
      "title": "Service mesh (Istio ambient)",
      "blocks": [
        {
          "type": "text",
          "content": "Both AWS targets run an Istio ambient service mesh (STRICT mTLS + identity-based L4 authorization between all services). bin/setup.sh (EKS) / bin/startup.sh (EC2) install it right after KEDA; policies live in k8s/istio.yaml. See Service Mesh for the full model. AWS-target specifics:"
        },
        {
          "type": "list",
          "items": [
            "EKS uses Auto Mode + ambient (AWS-recommended). istiod runs HA (2 replicas",
            "PDB). The node SecurityGroups must allow node↔node HBONE :15008 (cross-node"
          ]
        },
        {
          "type": "text",
          "content": "mTLS) plus istiod xDS :15012 / webhook :15017. If AWS's Auto Mode guidance pins different CNI conf/bin dirs, pass them via --set values.cni.cniConfDir/cniBinDir in setup.sh. Validate capture across all nodes and under a Karpenter scale-up."
        },
        {
          "type": "list",
          "items": [
            "EC2 is single-node Minikube; ambient installs trivially. The mesh adds"
          ]
        },
        {
          "type": "text",
          "content": "~0.3–0.7 GiB (istiod + ztunnel). The default is m5.4xlarge — the smallest allowed instance on which every HPA can reach maxReplicas at once; t3.2xlarge still runs the stack at steady state (lower the ResourceQuota to match — see k8s/resource-limits.yaml). To run a t3.xlarge instead, deploy with LEAN=1 — it drops the optional observability/admin services and single-replicas every workload so the core stack + mesh fits. Set it at launch (CFN Lean param): LEAN=1 deploy/aws/ec2/bin/setup.sh (or pipeline-manager infra provision --target ec2 --lean --instance-type t3.xlarge), or on the box: LEAN=1 sudo -E bash deploy/aws/ec2/bin/startup.sh (-E preserves the env through sudo). See Service Mesh: LEAN mode."
        },
        {
          "type": "list",
          "items": [
            "Ingress: the ALB terminates TLS (ACM) and forwards plain HTTP to nginx:8080,"
          ]
        },
        {
          "type": "text",
          "content": "which is carved out of STRICT (PERMISSIVE) — the ALB health check on :8080/health rides the same carve-out."
        },
        {
          "type": "list",
          "items": [
            "Redis runs as Sentinel HA on both targets (redis-sentinel.yaml); clients reach"
          ]
        },
        {
          "type": "text",
          "content": "redis-sentinel:26379 + redis:6379, both meshed."
        }
      ],
      "anchor": "service-mesh-istio-ambient"
    },
    {
      "id": "deployment-modes-public-vs-private",
      "title": "Deployment modes (public vs private)",
      "blocks": [
        {
          "type": "text",
          "content": "Either target (EC2 or EKS) deploys in one of two modes. Both put the compute in private subnets and terminate TLS at an ALB with a publicly-trusted, DNS-validated ACM cert — so both require --domain + --hosted-zone-id (the public Route 53 zone is where ACM validates the cert). The mode flips only the ALB scheme and the DNS record:"
        },
        {
          "type": "table",
          "headers": [
            "",
            "private (inside-AWS-only, default)",
            "public"
          ],
          "rows": [
            [
              "ALB scheme",
              "internal, private subnets",
              "internet-facing, public subnets"
            ],
            [
              "Compute (instance / tasks)",
              "private subnet, no public IP",
              "private subnet, no public IP"
            ],
            [
              "DNS",
              "Route 53 private zone alias → internal ALB",
              "public Route 53 alias → ALB"
            ],
            [
              "Reachable from",
              "inside the VPC (peered / VPN / Direct Connect)",
              "the public internet"
            ],
            [
              "CodeBuild",
              "VPC-attached (PIPELINE_VPC_ID / SUBNET_IDS / SECURITY_GROUP_IDS)",
              "AWS-managed network, reaches the ALB over the internet"
            ],
            [
              "Plugin pull",
              "https://<domain>/v2/ (resolves in-VPC)",
              "https://<domain>/v2/ (public)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "In private mode, EC2 folds the VPC interface endpoints (S3, Logs, Secrets Manager, KMS, STS, CodeBuild, ECR) and the Route 53 private-zone alias to the internal ALB into its single stack, gated on DeployMode=private (no separate prereqs stack). EKS sets the ALB Ingress to scheme: internal and aliases the domain to it; eksctl provisions the cluster VPC (public + private subnets, NAT). Both request a DNS-validated ACM cert and alias the domain to the ALB (public alias or private zone). For VPC-attached CodeBuild plugin pulls, supply PIPELINE_VPC_ID / SUBNET_IDS and build-dependency egress (NAT / internal mirrors)."
        },
        {
          "type": "text",
          "content": "Use the matching quickstart below: Public or Private."
        }
      ],
      "anchor": "deployment-modes-public-vs-private"
    },
    {
      "id": "public-deployment-quickstart",
      "title": "Public deployment (quickstart)",
      "blocks": [
        {
          "type": "text",
          "content": "A public deployment uses an internet-facing ALB so the dashboard, API, and plugin registry are reachable from the internet over HTTPS (the compute still stays private behind it). See Deployment modes for the full comparison."
        },
        {
          "type": "text",
          "content": "Prerequisites (both targets)"
        },
        {
          "type": "list",
          "items": [
            "AWS CLI configured with credentials for the target account/region.",
            "A registered domain and its public Route 53 hosted zone — required. The stack requests a DNS-validated ACM cert for the domain against this zone, so setup.sh refuses to start without --domain + --hosted-zone-id.",
            "A GitHub account + personal access token (PAT). The service images live on GitHub Container Registry (ghcr.io/pipeline-builder-holdings/); they're public, but GitHub rate-limits anonymous* pulls (60/hr) which trips mid-deploy when all 12 service images pull at once. Generate your own PAT under your GitHub account: on GitHub go to Settings → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic) (https://github.com/settings/tokens) and check only the read:packages scope. Then pass --ghcr-token <your-pat> (ghcr.io validates only the token for PAT auth — there is no username flag to set; the deploy uses a fixed internal value). Don't reuse a token from these docs or another deployment. See GhcrToken rejected for the fine-grained-PAT option and details.",
            "EC2 only: an EC2 key pair in the target region (--key-pair) for break-glass serial-console access (routine access is via SSM)."
          ]
        },
        {
          "type": "text",
          "content": "1. Deploy in public mode"
        },
        {
          "type": "text",
          "content": "Pick the target. Both take --deploy-mode public; everything else matches the private flow."
        },
        {
          "type": "code",
          "content": "# EC2 — single Minikube instance behind an internet-facing ALB\ncd deploy/aws/ec2\nbash bin/setup.sh --deploy-mode public \\\n  --key-pair my-keypair \\\n  --domain pipeline.example.com \\\n  --hosted-zone-id Z1234567890 \\\n  --ghcr-token ghp_xxxxxxxxxxxx\n\n# EKS — managed Kubernetes (Auto Mode) behind an internet-facing ALB Ingress\ncd deploy/aws/eks\nbash bin/setup.sh --deploy-mode public \\\n  --domain pipeline.example.com \\\n  --hosted-zone-id Z1234567890 \\\n  --ghcr-token ghp_xxxxxxxxxxxx",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The ACM cert DNS-validates during the deploy, so expect setup.sh to wait a few minutes for the cert to reach ISSUED (EC2: while CloudFormation is CREATE_IN_PROGRESS; EKS: aws acm wait certificate-validated). setup.sh runs from your machine with your credentials. The EC2 Deploy section also shows the raw-CloudFormation equivalent."
        },
        {
          "type": "text",
          "content": "2. Get the URL"
        },
        {
          "type": "text",
          "content": "The URL is simply https://<your-domain> (the value you passed to --domain), reachable once the Route 53 alias resolves and the target(s) pass health checks — a few minutes after the stack completes, while the instance bootstraps / tasks start. To read it back from the stack outputs:"
        },
        {
          "type": "code",
          "content": "# EC2 — ApplicationURL output is the full https:// URL\naws cloudformation describe-stacks --stack-name pipeline-builder \\\n  --query 'Stacks[0].Outputs[?OutputKey==`ApplicationURL`].OutputValue' --output text\n\n# EKS — the URL is https://<your-domain> (the Route 53 alias setup.sh creates → the ALB Ingress).\n# Confirm the ALB hostname the Ingress was assigned:\nkubectl get ingress pb-ingress -n pipeline-builder \\\n  -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "3. Initialize the platform"
        },
        {
          "type": "text",
          "content": "Public install is otherwise identical to private — by default the admin user is registered and plugins loaded automatically (EC2 self-inits on first boot; EKS self-inits in setup.sh's final phase over a kubectl port-forward). To do it yourself, deploy with --init manual and follow Post-Deploy Steps."
        },
        {
          "type": "note",
          "content": "Note: \"public\" exposes only the ALB. The instance/nodes have no public IP and no inbound SSH; admin access is still SSM Session Manager (EC2) or kubectl (EKS). To make a deployment internal-only later, redeploy with --deploy-mode private (default). See Deployment mode (DEPLOY_MODE) for the full mode comparison."
        }
      ],
      "anchor": "public-deployment-quickstart",
      "subAnchors": [
        "prerequisites-both-targets",
        "1-deploy-in-public-mode",
        "2-get-the-url",
        "3-initialize-the-platform"
      ]
    },
    {
      "id": "private-deployment-quickstart",
      "title": "Private deployment (quickstart)",
      "blocks": [
        {
          "type": "text",
          "content": "A private deployment uses an internal-scheme ALB — reachable only from inside your AWS network (the VPC, peered VPCs, or via VPN / Direct Connect), never the public internet. This is the default mode. See Deployment modes for the full comparison."
        },
        {
          "type": "text",
          "content": "Prerequisites (both targets)"
        },
        {
          "type": "text",
          "content": "Identical to the Public quickstart above: AWS CLI, a registered domain + public Route 53 hosted zone, a GitHub PAT (--ghcr-token), and — EC2 only — an EC2 key pair."
        },
        {
          "type": "note",
          "content": "The public Route 53 hosted zone is still required even in private mode: ACM validates the cert via a public DNS record. The private hosted zone (for in-VPC resolution of your domain) is created automatically by the stack — you don't supply it."
        },
        {
          "type": "text",
          "content": "1. Deploy in private mode"
        },
        {
          "type": "text",
          "content": "private is the default, so --deploy-mode private is optional (shown for clarity). Same flags as public, minus the public exposure."
        },
        {
          "type": "code",
          "content": "# EC2 — single Minikube instance behind an internal ALB\ncd deploy/aws/ec2\nbash bin/setup.sh --deploy-mode private \\\n  --key-pair my-keypair \\\n  --domain pipeline.example.com \\\n  --hosted-zone-id Z1234567890 \\\n  --ghcr-token ghp_xxxxxxxxxxxx\n\n# EKS — managed Kubernetes (Auto Mode) behind an internal ALB Ingress\ncd deploy/aws/eks\nbash bin/setup.sh --deploy-mode private \\\n  --domain pipeline.example.com \\\n  --hosted-zone-id Z1234567890 \\\n  --ghcr-token ghp_xxxxxxxxxxxx",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "In private mode, EC2 also folds the VPC interface endpoints (S3, Logs, Secrets Manager, KMS, STS, CodeBuild, ECR) and the Route 53 private-zone alias to the internal ALB into its single stack (gated on DeployMode=private, no separate prereqs stack). EKS sets the ALB Ingress to scheme: internal and aliases the domain to it. Either way the ACM cert still DNS-validates during the deploy, so expect a few minutes of waiting for it to issue."
        },
        {
          "type": "text",
          "content": "2. Get the URL"
        },
        {
          "type": "text",
          "content": "The URL is the same https://<your-domain>, but it resolves only from inside the VPC (via the private hosted zone) — it will not resolve from your laptop or the public internet. For EC2, read it back from the stack output (ApplicationURL); for EKS the URL is https://<your-domain> from the Route 53 alias, and you can confirm the ALB hostname as in the public step 2."
        },
        {
          "type": "text",
          "content": "3. Initialize the platform"
        },
        {
          "type": "text",
          "content": "By default this happens automatically. EC2 runs init-platform.sh ec2 on first boot (as the minikube user, in-VPC); EKS runs init-platform.sh eks from setup.sh's final phase over a kubectl port-forward to svc/nginx. Both register the admin (default password) and load plugins/compliance/samples — watch EC2 with sudo tail -f /var/log/user-data.log (after SSM)."
        },
        {
          "type": "text",
          "content": "If you deployed with --init manual (or want to re-run / set real admin creds):"
        },
        {
          "type": "list",
          "items": [
            "EC2 — SSM into the instance (aws ssm start-session --target <instance-id>), sudo -iu minikube, cd /opt/pipeline/pipeline-builder, then run ./deploy/bin/init-platform.sh ec2; it's already in-VPC.",
            "EKS — run ./deploy/bin/init-platform.sh eks with kubectl access to the cluster. It port-forwards svc/nginx (8080), so it works without the domain resolving — no VPC-attached host required."
          ]
        },
        {
          "type": "text",
          "content": "Then load plugins per Post-Deploy Steps."
        },
        {
          "type": "note",
          "content": "Note: private mode also wires CodeBuild into the VPC (PIPELINE_VPC_ID / SUBNET_IDS from the foundation VPC) so it can reach the internal ALB and pull plugin images over https://<domain>/v2/. You still supply egress (NAT / package mirrors) for build dependencies. See Deployment mode (DEPLOY_MODE) for the full comparison."
        }
      ],
      "anchor": "private-deployment-quickstart",
      "subAnchors": [
        "prerequisites-both-targets-1",
        "1-deploy-in-private-mode",
        "2-get-the-url-1",
        "3-initialize-the-platform-1"
      ]
    },
    {
      "id": "ec2",
      "title": "EC2",
      "blocks": [
        {
          "type": "text",
          "content": "Single hardened EC2 instance running Minikube with all services."
        },
        {
          "type": "text",
          "content": "Prerequisites"
        },
        {
          "type": "list",
          "items": [
            "AWS CLI configured",
            "EC2 key pair in target region",
            "A registered domain + its public Route 53 hosted zone (required — the template requests a DNS-validated ACM cert against it; required in both public and private mode)"
          ]
        },
        {
          "type": "text",
          "content": "Deploy"
        },
        {
          "type": "text",
          "content": "For the one-command happy path, use the Public or Private quickstart — both run bin/setup.sh from your machine with your credentials (so the instance role needs no CloudFormation permissions). An ALB fronts the always-private instance and terminates TLS with an ACM cert the template DNS-validates against your zone, so --domain + --hosted-zone-id are required; setup.sh refuses to start without them."
        },
        {
          "type": "text",
          "content": "Manual alternative (raw CloudFormation). Deploys the same single stack — nothing to follow up with. The ACM cert DNS-validates during stack creation, so expect a few minutes in CREATE_IN_PROGRESS:"
        },
        {
          "type": "code",
          "content": "cd deploy/aws/ec2\n\naws cloudformation deploy \\\n  --stack-name pipeline-builder \\\n  --template-file template.yaml \\\n  --parameter-overrides \\\n    DeployMode=private \\\n    DomainName=pipeline.example.com \\\n    HostedZoneId=Z1234567890 \\\n    KeyPairName=my-keypair \\\n    GhcrToken=ghp_xxxxxxxxxxxx \\\n  --capabilities CAPABILITY_IAM\n# (DeployMode=public for an internet-facing ALB; domain + zone still required.)",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Get the URL:"
        },
        {
          "type": "code",
          "content": "aws cloudformation describe-stacks --stack-name pipeline-builder \\\n  --query 'Stacks[0].Outputs[?OutputKey==`ApplicationURL`].OutputValue' --output text",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Parameters"
        },
        {
          "type": "table",
          "headers": [
            "Parameter",
            "Required",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "KeyPairName",
              "Yes",
              "—",
              "EC2 key pair (serial-console/break-glass; routine access is via SSM)"
            ],
            [
              "GhcrToken",
              "Yes",
              "—",
              "GHCR token for pulling images"
            ],
            [
              "DomainName",
              "Yes",
              "—",
              "FQDN — ACM cert + Route 53 alias to the ALB"
            ],
            [
              "HostedZoneId",
              "Yes",
              "—",
              "Public Route 53 zone ID (ACM DNS validation + alias)"
            ],
            [
              "InstanceType",
              "No",
              "m5.4xlarge",
              "EC2 instance type (16 vCPU / 64 GiB) — the smallest size on which every HPA can reach maxReplicas alongside the mesh. t3.2xlarge (8 vCPU / 32 GiB) runs the stack at steady state with less headroom; use t3.xlarge only with Lean=true."
            ],
            [
              "Lean",
              "No",
              "false",
              "When true, omit the optional observability/admin services + single-replica everything so the core stack + mesh fits a t3.xlarge. Pair with InstanceType=t3.xlarge. See Service Mesh: LEAN mode."
            ],
            [
              "PlatformModelEnabled",
              "No",
              "true",
              "Whether the deployment runs the Platform model on Amazon Bedrock: true grants ask-agent's and pipeline's workload roles (AskAgentAwsRole, PipelineAwsRole; never the instance role) invoke on exactly BedrockProfiles; false leaves every AI request to name a provider and a key. bin/setup.sh --platform-model / --no-platform-model sets it; bootstrap.sh writes the choice to .env."
            ],
            [
              "BedrockProfiles",
              "No",
              "(empty)",
              "Up to four comma-separated geographic inference profile ids (us., us-gov., eu., apac.) for the Platform model; the first is the default model. bin/setup.sh fills in Haiku 5.5 + Sonnet 5.5 for the region's geography when you give none; deploying the template directly with PlatformModelEnabled=true requires it. global. is refused."
            ],
            [
              "PlatformModelMonthlyBudgetUsd",
              "No",
              "(empty)",
              "An AWS Budget (USD/month) on Bedrock spend, alerting AlertEmail at 80% actual and 100% forecast. Only with PlatformModelEnabled=true; bin/setup.sh --platform-model-budget."
            ],
            [
              "EbsVolumeSize",
              "No",
              "60",
              "Root volume size in GiB (OS, binaries)"
            ],
            [
              "DataVolumeSize",
              "No",
              "580",
              "Data volume size in GiB (/opt/pipeline, gp3 encrypted) — Docker, plugins, registry, databases. Minimum 520, above 2x what the stack commits to this volume: 160 GiB of declared PersistentVolume claims (8 x 20 GiB) plus the 80 GiB minikube node disk, which lives here because Docker's data-root does. Two of those claims are the Postgres read replica — one per ordinal its KEDA autoscaler may reach, because automation must not be able to scale into a Pending pod. A standby holds a FULL copy of the database, not a subset; hostPath capacity is nominal, so unused ordinals consume nothing in practice."
            ],
            [
              "GitRepo",
              "No",
              "(this repo)",
              "Git repository URL"
            ],
            [
              "GitBranch",
              "No",
              "main",
              "Branch to deploy"
            ],
            [
              "GitRef",
              "No",
              "(empty)",
              "Tag, branch or commit SHA to pin the checkout to (a reproducible deploy or rollback); empty tracks the tip of GitBranch"
            ],
            [
              "DeployMode",
              "No",
              "private",
              "public (internet-facing ALB) or private (internal ALB, plus the VPC interface endpoints and a Route 53 private zone) — see Deployment mode"
            ],
            [
              "AutoInit",
              "No",
              "true",
              "Run init-platform on first boot (register the admin, build the bootstrap image, load plugins, compliance rules and sample pipelines; adds ~30-60 min, progress in /var/log/user-data.log). false leaves it to you"
            ],
            [
              "AdminPassword",
              "No",
              "(empty)",
              "Initial admin (admin@internal) password for AutoInit. Empty generates a random one into a root-only file (sudo cat /home/minikube/.admin-credentials over SSM), never logged"
            ],
            [
              "DataVolumeSnapshotRetention",
              "No",
              "7",
              "Daily data-volume snapshots kept (Data Lifecycle Manager, 03:00 UTC, 1-90) — on this single-node target the snapshots are the backups"
            ],
            [
              "BillingProvider",
              "No",
              "stub",
              "stub, aws-marketplace or stripe; must match BILLING_PROVIDER in .env (see Billing providers)"
            ],
            [
              "TokenSigningKmsAlias",
              "No",
              "alias/pipeline-builder-token-signing",
              "Alias of the KMS signing key the stack creates for TOKEN_SIGNING_MODE=kms; must match TOKEN_SIGNING_KMS_KEY_ID in .env. Two stacks in one account need different aliases"
            ],
            [
              "SecretEncryptionKmsKeyId",
              "No",
              "(empty)",
              "Single-master KMS mode: the CMK (alias or key id, never an ARN) wrapping SECRET_ENCRYPTION_KEY; pair with SECRET_ENCRYPTION_KMS_CIPHERTEXT in .env"
            ],
            [
              "SecretEncryptionPerOrgKms",
              "No",
              "false",
              "Per-org KMS mode: each org's master wrapped under its own CMK (the instance role and pipeline's PipelineAwsRole get kms:Decrypt)"
            ],
            [
              "EmailEnabled",
              "No",
              "true",
              "Provision an SES sending identity for DomainName and set EMAIL_ENABLED — see Email (SES)"
            ],
            [
              "CreateSesIdentity",
              "No",
              "true",
              "false when the domain is already a verified SES identity in this account and region"
            ],
            [
              "EmailFrom / EmailFromName",
              "No",
              "(empty) / pipeline-builder",
              "Sender address (scopes the ses:SendEmail grant; empty = noreply@<DomainName>) and display name"
            ],
            [
              "AlertEmail",
              "No",
              "(empty)",
              "Address subscribed to the SES bounce/complaint SNS topic"
            ],
            [
              "SlackCriticalWebhookUrl / SlackWarningWebhookUrl",
              "No",
              "(empty)",
              "Platform-wide Alertmanager Slack webhooks (critical, warning), held in Secrets Manager; set both or neither"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Storage Requirements"
        },
        {
          "type": "text",
          "content": "The EC2 deployment uses two EBS volumes:"
        },
        {
          "type": "table",
          "headers": [
            "Volume",
            "Default",
            "Mount",
            "Contents"
          ],
          "rows": [
            [
              "Root",
              "60 GiB",
              "/",
              "OS, Docker/minikube binaries, app code"
            ],
            [
              "Data",
              "580 GiB",
              "/opt/pipeline",
              "Docker layers, plugin artifacts, registry, databases, logs"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Data volume breakdown:"
        },
        {
          "type": "table",
          "headers": [
            "Component",
            "build_image",
            "prebuilt",
            "prebuilt + --cleanup"
          ],
          "rows": [
            [
              "Docker build cache + images",
              "20-30 GB",
              "60-90 GB",
              "60-90 GB"
            ],
            [
              "Plugin artifacts (image.tar + plugin.zip)",
              "0 GB",
              "130-190 GB",
              "0 GB"
            ],
            [
              "Registry (pushed images)",
              "40-60 GB",
              "40-60 GB",
              "40-60 GB"
            ],
            [
              "PostgreSQL + MongoDB",
              "5-15 GB",
              "5-15 GB",
              "5-15 GB"
            ],
            [
              "Minikube + logs + metrics",
              "15-25 GB",
              "15-25 GB",
              "15-25 GB"
            ],
            [
              "Total",
              "80-130 GB",
              "250-380 GB",
              "120-190 GB"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The figures above are OBSERVED usage. The volume is sized from what the stack commits instead, at a 2x minimum — 180 GiB of declared PV claims (nine hostPath PVs in k8s/, all under /opt/pipeline/pipeline-data, each claiming 20 GiB; two are the Postgres read-replica ordinals) plus the 80 GiB minikube node disk, so the floor is 520 GiB. Postgres and MongoDB using 5-15 GB today does not lower it: the claims are what a CSI would enforce if this target ever stopped using hostPaths, and the node disk is a real file on this volume either way."
        },
        {
          "type": "text",
          "content": "Recommendations:"
        },
        {
          "type": "table",
          "headers": [
            "Plugin strategy",
            "Data volume",
            "Notes"
          ],
          "rows": [
            [
              "build_image (default)",
              "520 GB",
              "The floor. Builds from Dockerfile at upload time"
            ],
            [
              "prebuilt with --cleanup",
              "580 GB",
              "Removes artifacts after upload"
            ],
            [
              "prebuilt without cleanup",
              "740 GB",
              "Keeps 130-190 GB of artifacts for re-runs"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Daily runtime operations (after initial plugin load) add ~1-5 GB/month from database growth and logs. Add a weekly Docker prune cron to reclaim build cache:"
        },
        {
          "type": "code",
          "content": "# /etc/cron.weekly/docker-prune\ndocker system prune -af --filter \"until=168h\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Expanding EBS Volume"
        },
        {
          "type": "text",
          "content": "If you need more storage after deployment (e.g., switching to prebuilt), expand the data volume live — no reboot required:"
        },
        {
          "type": "code",
          "content": "# 1. Find the data volume ID\nINSTANCE_ID=$(curl -s -H \"X-aws-ec2-metadata-token: $(curl -s -X PUT \\\n  http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')\" \\\n  http://169.254.169.254/latest/meta-data/instance-id)\n\nVOL_ID=$(aws ec2 describe-volumes \\\n  --filters \"Name=attachment.instance-id,Values=$INSTANCE_ID\" \"Name=tag:Name,Values=*data*\" \\\n  --query 'Volumes[0].VolumeId' --output text)\n\n# 2. Expand to desired size (e.g., 740 GiB for prebuilt without cleanup)\naws ec2 modify-volume --volume-id $VOL_ID --size 740\n\n# 3. Wait for modification to complete (~30s)\nwatch -n5 \"aws ec2 describe-volumes-modifications --volume-ids $VOL_ID \\\n  --query 'VolumesModifications[0].ModificationState' --output text\"\n# Wait until it shows \"optimizing\" or \"completed\"\n\n# 4. Grow the partition and filesystem (on the EC2 instance)\nDEVICE=$(lsblk -no PKNAME $(findmnt -n -o SOURCE /opt/pipeline))\nPART=$(lsblk -no PARTNUM $(findmnt -n -o SOURCE /opt/pipeline) 2>/dev/null)\n[ -n \"$PART\" ] && sudo growpart /dev/$DEVICE $PART\nsudo xfs_growfs /opt/pipeline    # XFS filesystem\n# or: sudo resize2fs $(findmnt -n -o SOURCE /opt/pipeline)   # ext4 filesystem\n\n# 5. Verify\ndf -h /opt/pipeline",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Deploy with a larger data volume upfront:"
        },
        {
          "type": "code",
          "content": "aws cloudformation deploy \\\n  --stack-name pipeline-builder \\\n  --template-file template.yaml \\\n  --parameter-overrides \\\n    DataVolumeSize=580 \\\n    KeyPairName=my-key \\\n    GhcrToken=ghp_xxx \\\n  --capabilities CAPABILITY_IAM",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "What Happens"
        },
        {
          "type": "list",
          "items": [
            "CloudFormation creates the VPC (2 AZs: public + private subnets), NAT gateway, ALB + ACM cert, security groups, the private EC2 instance, and the Route 53 alias to the ALB",
            "EC2 UserData clones the repo and runs bootstrap.sh, which:",
            "Updates OS, installs fail2ban, disables SSH password auth",
            "Installs Docker, Minikube, kubectl",
            "Generates .env with random secrets (JWT keys, DB passwords)",
            "Runs startup.sh — creates Minikube (fresh, no cluster yet), installs the mesh/KEDA, deploys all K8s manifests",
            "Sets one iptables bridge: instance :30080 → Minikube NodePort 30080 (the ALB target). TLS is terminated at the ALB (ACM) — no cert on the box."
          ]
        },
        {
          "type": "note",
          "content": "First boot always CREATES a fresh cluster — startup.sh finds no existing profile, so it never prompts (the RECREATE prompt is TTY-gated and only reached on an existing cluster; a non-interactive UserData run has no TTY). If you later SSH onto the box and re-run startup.sh against a running/stopped cluster, it resumes by default; force a cluster rebuild with RECREATE=y sudo -u minikube deploy/aws/ec2/bin/startup.sh. The EC2 data lives on the host ($DATA_DIR), so a rebuild re-mounts the same data — to truly wipe, clear $DATA_DIR on the host first."
        },
        {
          "type": "text",
          "content": "Post-Deploy"
        },
        {
          "type": "text",
          "content": "The instance is private (no public IP); use SSM:"
        },
        {
          "type": "code",
          "content": "# Watch bootstrap progress\naws ssm start-session --target <instance-id>   # then: sudo tail -f /var/log/user-data.log\n\n# Check pods\naws ssm start-session --target <instance-id>   # then: sudo -u minikube kubectl get pods -n pipeline-builder",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The ALB target reports unhealthy (503) until the instance finishes bootstrapping Minikube + services — expected; it self-heals."
        },
        {
          "type": "text",
          "content": "Scripts"
        },
        {
          "type": "text",
          "content": "All in deploy/aws/ec2/bin/. On the instance the repo is checked out under the data volume, so the scripts live at /opt/pipeline/pipeline-builder/deploy/aws/ec2/bin/."
        },
        {
          "type": "table",
          "headers": [
            "Script",
            "Purpose",
            "Run as"
          ],
          "rows": [
            [
              "setup.sh",
              "Deploy the stack (private mode folds endpoints + private zone into it) — from your machine",
              "operator"
            ],
            [
              "bootstrap.sh",
              "Full EC2 setup (runs automatically via UserData)",
              "root"
            ],
            [
              "startup.sh",
              "Start Minikube + deploy K8s manifests + the ALB-target iptables bridge",
              "root (sudo)"
            ],
            [
              "shutdown.sh",
              "Stop Minikube + remove iptables rules",
              "root (sudo)"
            ],
            [
              "boot-recover.sh",
              "Bring the cluster back after an instance stop/start (ExecStart of the pipeline-minikube systemd unit bootstrap.sh installs; shutdown.sh is its ExecStop)",
              "systemd"
            ],
            [
              "backup.sh / restore.sh",
              "Database backup and restore (wrappers over deploy/bin/backup.sh / restore.sh via kubectl; see Deploy Operations)",
              "the minikube user (kubectl context)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The instance has no public IP / no SSH — connect with SSM Session Manager first:"
        },
        {
          "type": "code",
          "content": "aws ssm start-session --target <instance-id>   # then, on the instance:\n\n# Start (after bootstrap or reboot)\nsudo bash /opt/pipeline/pipeline-builder/deploy/aws/ec2/bin/startup.sh\n\n# Stop\nsudo bash /opt/pipeline/pipeline-builder/deploy/aws/ec2/bin/shutdown.sh\n\n# Check pod status\nsudo -u minikube kubectl get pods -n pipeline-builder",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Security"
        },
        {
          "type": "list",
          "items": [
            "Instance is always private — no public IP; the internet-facing ALB is the only public surface",
            "Instance SG: only the ALB SG → 30080 — no 0.0.0.0/0, no public SSH (port 22 closed; access via SSM Session Manager)",
            "TLS terminated at the ALB with an ACM cert (no private key on the box); HTTPS-only (TLS1.2+), 80→443 redirect at the ALB",
            "IMDSv2 required (token-based metadata); encrypted gp3 EBS; automatic security updates (dnf-automatic)",
            "The instance role stays on the host side of IMDS for ask-agent and pipeline: they call AWS as their own one-hour workload roles (AskAgentAwsRole, PipelineAwsRole), and their network policies do not reach 169.254.169.254; plugin never reaches it either"
          ]
        },
        {
          "type": "text",
          "content": "TLS"
        },
        {
          "type": "text",
          "content": "TLS is terminated at the ALB with an ACM certificate the template requests and DNS-validates against HostedZoneId. ACM auto-renews it; there is no certbot/Let's Encrypt and no cert on the instance. nginx serves plain HTTP behind the ALB."
        },
        {
          "type": "text",
          "content": "Deployment mode (DEPLOY_MODE)"
        },
        {
          "type": "text",
          "content": "See Deployment modes for the public/private comparison and what each changes. DEPLOY_MODE defaults to private; pass --deploy-mode public (or DEPLOY_MODE=public) for the internet-facing posture. The instance is always private and TLS is always ACM-at-the-ALB regardless of mode; the private-mode VPC endpoints + private-zone alias are folded into the single stack (gated on DeployMode=private) — no separate prereqs stack."
        },
        {
          "type": "text",
          "content": "DEPLOY_MODE and the VPC identity (PIPELINE_VPC_ID / PIPELINE_SUBNET_IDS) are injected into the instance .env automatically by bootstrap.sh (exported from the template's UserData, from the stack's VPC + private subnets) — and passed through to the first-boot init — so the synthesized CodeBuild attaches to the VPC and init-platform.sh's private-mode preflight passes with no manual step. (If you run init-platform.sh by hand on the box, the values are already in .env.)"
        },
        {
          "type": "text",
          "content": "Teardown"
        },
        {
          "type": "code",
          "content": "aws cloudformation delete-stack --stack-name pipeline-builder\naws cloudformation wait stack-delete-complete --stack-name pipeline-builder",
          "language": "bash"
        }
      ],
      "anchor": "ec2",
      "subAnchors": [
        "prerequisites",
        "deploy",
        "parameters",
        "storage-requirements",
        "expanding-ebs-volume",
        "what-happens",
        "post-deploy",
        "scripts",
        "security",
        "tls",
        "deployment-mode-deploy-mode",
        "teardown"
      ]
    },
    {
      "id": "eks",
      "title": "EKS",
      "blocks": [
        {
          "type": "text",
          "content": "Managed Kubernetes on Amazon EKS Auto Mode — AWS-managed, Karpenter-scaled EC2 nodes with the AWS Load Balancer Controller, EBS CSI, and CoreDNS built in (EFS CSI added by the deploy). One orchestrator script stands up the cluster and applies the same Kubernetes workloads as the minikube/ec2 targets, tuned for multi-node (PVC storage, ALB Ingress)."
        },
        {
          "type": "note",
          "content": "Why EKS Auto Mode? Plugin/base images are built with rootless BuildKit, which needs an unconfined seccomp profile to create its user namespace — only possible on EC2-backed Kubernetes nodes (securityContext.seccompProfile: Unconfined). Auto Mode keeps node management hands-off while running on EC2, so BuildKit works and the proven k8s manifests are reused as-is."
        },
        {
          "type": "text",
          "content": "Prerequisites"
        },
        {
          "type": "list",
          "items": [
            "AWS CLI + working credentials for the target account/region.",
            "eksctl (creates/destroys the Auto Mode cluster) — auto-installed by setup.sh/shutdown.sh (latest binary) when it isn't already on PATH.",
            "kubectl (applies the manifests), openssl (registry token keypair), and envsubst (renders cluster.yaml + the manifests). infra provision checks all of these; deploy/bin/provision-docker.sh --target eks installs them in a throwaway container if you'd rather not put them on your host.",
            "A registered domain + its public Route 53 hosted zone (required — the deploy requests a DNS-validated ACM cert against it)."
          ]
        },
        {
          "type": "text",
          "content": "Deploy"
        },
        {
          "type": "text",
          "content": "Use the Public or Private quickstart for the one-command path — bin/setup.sh runs all phases end to end. It requests a DNS-validated ACM cert for --domain and terminates TLS at the ALB Ingress (no certbot, no self-signed cert), so --domain + --hosted-zone-id are required in both modes. The cert validates mid-deploy (aws acm wait certificate-validated), so expect a few minutes of waiting there."
        },
        {
          "type": "text",
          "content": "Parameters"
        },
        {
          "type": "table",
          "headers": [
            "Parameter",
            "Required",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "--domain",
              "Yes",
              "—",
              "FQDN — ACM cert + Route 53 alias to the ALB Ingress"
            ],
            [
              "--hosted-zone-id",
              "Yes",
              "—",
              "Public Route 53 zone ID (ACM DNS validation + alias)"
            ],
            [
              "--ghcr-token",
              "Yes",
              "—",
              "GHCR token for pulling the service images"
            ],
            [
              "--deploy-mode",
              "No",
              "private",
              "public (internet-facing ALB) or private (internal)"
            ],
            [
              "--cluster-name",
              "No",
              "pipeline-builder",
              "EKS cluster name (set a second one to run multiple environments)"
            ],
            [
              "--no-email",
              "No",
              "—",
              "Skip SES (transactional email is provisioned by default)"
            ],
            [
              "--email-from",
              "No",
              "noreply@<domain>",
              "From address SES sends as"
            ],
            [
              "--email-from-name",
              "No",
              "pipeline-builder",
              "Display name on outbound email"
            ],
            [
              "--no-create-ses-identity",
              "No",
              "—",
              "Skip creating the SES identity (domain already verified in this account)"
            ],
            [
              "--alert-email",
              "No",
              "—",
              "Subscribe an address to the SES bounce/complaint SNS topic"
            ],
            [
              "--region",
              "No",
              "us-east-1",
              "AWS region"
            ],
            [
              "--slack-critical-url / --slack-warning-url",
              "No",
              "—",
              "Platform-wide Alertmanager Slack webhooks (critical, warning); --no-ops-slack runs without them"
            ],
            [
              "--eks-version",
              "No",
              "1.36",
              "EKS Kubernetes version for a fresh cluster (latest tracks the newest)"
            ],
            [
              "--no-auto-init",
              "No",
              "—",
              "Skip phase 9's init-platform (it runs by default; AUTO_INIT=false does the same)"
            ],
            [
              "--from-phase / --to-phase / --only-phase",
              "No",
              "1 / 10",
              "Run a subset of the phases"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Deployment mode (DEPLOY_MODE)"
        },
        {
          "type": "text",
          "content": "See Deployment modes for the public/private comparison. DEPLOY_MODE defaults to private; set it in the env before setup.sh or use --deploy-mode public. On EKS it controls only the ALB Ingress scheme — internal (private) vs internet-facing (public) — and the Route 53 record. For VPC-attached CodeBuild plugin pulls in private mode, supply PIPELINE_VPC_ID / SUBNET_IDS (the eksctl cluster VPC)."
        },
        {
          "type": "text",
          "content": "Phases"
        },
        {
          "type": "text",
          "content": "bin/setup.sh runs these in order — there are no per-component CloudFormation stacks (eksctl manages the cluster's own stacks under the hood):"
        },
        {
          "type": "table",
          "headers": [
            "Phase",
            "Contents"
          ],
          "rows": [
            [
              "1. Cluster",
              "eksctl creates the EKS Auto Mode cluster (cluster/cluster.yaml), then the custom NodeClass + NodePool (NetworkPolicy enforcement, the compute ceiling) and the cluster addons (incl. aws-efs-csi-driver)"
            ],
            [
              "2. EFS",
              "Encrypted EFS filesystem + security group (NFS from the nodes) + mount targets in the private subnets → the pb-efs (RWX) StorageClass"
            ],
            [
              "3. ACM",
              "DNS-validated ACM cert for --domain (publishes the validation record to Route 53, waits for ISSUED)"
            ],
            [
              "4. Secrets",
              "Namespace + the secret/ConfigMap set the manifests expect (JWT, DB creds, registry token keypair, app-env, DB init, observability configs) — same layout as the ec2 target"
            ],
            [
              "5. Pod Identity",
              "SES ses:SendEmail/ses:SendRawEmail association for the platform ServiceAccount (when email is enabled)"
            ],
            [
              "6. KEDA, metrics-server, mesh",
              "Installs the KEDA operator (the ScaledObject autoscaler — Auto Mode doesn't bundle it), metrics-server (HPA and KEDA cpu/memory triggers) and the Istio ambient mesh"
            ],
            [
              "7. Workloads",
              "`kubectl kustomize k8s",
              "kubectl apply — all services: Nginx, Platform, Pipeline, Plugin, Quota, Billing, Message, Reporting, Compliance, Frontend, the in-cluster image-registry, observability (Prometheus, Loki, Alertmanager — surfaced via /dashboard/observability`), admin tools (PgAdmin, Mongo Express), and the ALB Ingress"
            ],
            [
              "8. Route 53",
              "A-alias --domain → the ALB the Ingress provisions"
            ],
            [
              "9. Init",
              "init-platform.sh eks over a kubectl port-forward (skipped with --no-auto-init / AUTO_INIT=false)"
            ],
            [
              "10. Smoke checks",
              "Post-provision checks; non-fatal"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Post-Deploy"
        },
        {
          "type": "text",
          "content": "setup.sh applies the manifests, then the pods need a minute or two to pull, start, and pass readiness. The ALB target group reports unhealthy (503) until nginx and the platform are ready — expected; it self-heals."
        },
        {
          "type": "code",
          "content": "# Watch the rollout reach a steady state\nkubectl get pods -n pipeline-builder -w\n\n# Wait on the gateway + core services\nkubectl rollout status deploy/nginx deploy/platform deploy/pipeline deploy/plugin -n pipeline-builder\n\n# Shell into a running pod (platform)\nkubectl exec -it deploy/platform -n pipeline-builder -- /bin/sh",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Plugin base images are seeded by init-platform.sh eks (the post-deploy step) — built by the in-cluster rootless buildkitd and pushed to the in-cluster registry; setup.sh itself doesn't build them. By default infra provision runs that init for you over a kubectl port-forward; with the raw script, run ./deploy/bin/init-platform.sh eks once the registry is up (see Post-Deploy Steps). It works from anywhere with kubectl access — no VPC-attached host needed, even in private mode."
        },
        {
          "type": "text",
          "content": "Storage Requirements"
        },
        {
          "type": "text",
          "content": "Persistent state lives on PVCs provisioned by the EBS/EFS CSI drivers — no EBS volumes to hand-manage. PostgreSQL, MongoDB, Redis, and the rest run as Kubernetes workloads (the postgres/mongo/redis images), not as RDS/DocumentDB/ElastiCache. Plugin images are built by an in-cluster rootless BuildKit sidecar and pushed to the in-cluster registry (there is no ECR dependency)."
        },
        {
          "type": "table",
          "headers": [
            "Resource",
            "Storage class",
            "Size",
            "Notes"
          ],
          "rows": [
            [
              "PostgreSQL",
              "pb-ebs (RWO)",
              "5-15 GB",
              "Pipelines, plugins, compliance, messages"
            ],
            [
              "MongoDB",
              "pb-ebs (RWO)",
              "10-20 GB",
              "Quota + billing records"
            ],
            [
              "Prometheus / Alertmanager / PgAdmin",
              "pb-ebs (RWO)",
              "1-10 GB each",
              "Metrics, alert state, admin UI"
            ],
            [
              "In-cluster registry",
              "none — RustFS",
              "—",
              "Stateless: images go to the registry bucket via the S3 storage driver"
            ],
            [
              "Loki",
              "none — RustFS",
              "—",
              "Chunks + index ship to the loki bucket"
            ],
            [
              "Redis",
              "pb-ebs (RWO)",
              "1-5 GB",
              "Sentinel HA StatefulSet (3 Redis + 3 Sentinel) — queues + cache"
            ],
            [
              "Plugin builds / uploads",
              "pb-efs (RWX)",
              "per-pod",
              "BuildKit layer cache + upload staging (shared in-pod with the sidecar)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Recommendations:"
        },
        {
          "type": "table",
          "headers": [
            "Resource",
            "Setting"
          ],
          "rows": [
            [
              "pb-ebs PVCs",
              "gp3, ReclaimPolicy: Retain — data survives a PVC/pod delete (clean up orphans manually)"
            ],
            [
              "pb-efs",
              "Elastic — grows automatically; no pre-provisioning"
            ],
            [
              "Registry growth",
              "Prune old plugin image tags from the in-cluster registry periodically"
            ]
          ]
        },
        {
          "type": "text",
          "content": "<a id=\"ec2-cost\"></a> Monthly cost — from the AWS Pricing API (us-east-1, 2026-10-09), at the template's own defaults."
        },
        {
          "type": "text",
          "content": "The default InstanceType is m5.4xlarge, the TOP of the range this doc used to quote as \"$140-265/mo\" — so a deploy that changes nothing pays the high end, not the low one. Storage was omitted entirely: EbsVolumeSize=60 + DataVolumeSize=580 is 640 GiB of gp3, about $51/mo on its own."
        },
        {
          "type": "table",
          "headers": [
            "Shape",
            "Compute",
            "560 GiB gp3",
            "Total 24/7"
          ],
          "rows": [
            [
              "Default — m5.4xlarge",
              "~$561",
              "~$45",
              "~$610-680/mo"
            ],
            [
              "t3.2xlarge",
              "~$243",
              "~$45",
              "~$290-360/mo"
            ],
            [
              "t3.xlarge (LEAN, smaller volumes)",
              "~$121",
              "~$20",
              "~$145-215/mo"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Ranges include the ALB, EIP and data transfer, which vary with use. As with EKS, stopping the instance when idle beats every other saving — this target is a single instance, so stopping it costs only the EBS."
        },
        {
          "type": "text",
          "content": "<a id=\"eks-cost\"></a> Monthly cost — MEASURED, not estimated."
        },
        {
          "type": "text",
          "content": "Taken from AWS Cost Explorer on 2026-10-09 for the cluster as it actually runs (6 nodes: 4x c6a.xlarge + 2x m5a.xlarge, ~34 workloads). The figures that used to sit here were a bottom-up estimate totalling ~$150-400/mo, and they were low by roughly 2-3x — the node line in particular assumed far fewer nodes than Karpenter actually schedules for this workload."
        },
        {
          "type": "table",
          "headers": [
            "Resource",
            "Cost"
          ],
          "rows": [
            [
              "EC2 compute (Karpenter, on-demand)",
              "~$560-640"
            ],
            [
              "EC2 - Other (EBS, NAT, data transfer)",
              "~$190-240"
            ],
            [
              "EKS control plane + Auto Mode",
              "~$73-80"
            ],
            [
              "ALB",
              "~$10-30"
            ],
            [
              "VPC, WAF, Secrets Manager, CloudWatch",
              "~$15-25"
            ],
            [
              "Total, running 24/7",
              "~$850-950/mo"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Two things move this number far more than any tuning:"
        },
        {
          "type": "list",
          "items": [
            "Shut it down when idle. Measured days with the cluster down came in at"
          ]
        },
        {
          "type": "text",
          "content": "$3-6/day against ~$29/day running (deploy/aws/eks/bin/shutdown.sh). For a dev or demo cluster this dwarfs every other saving available."
        },
        {
          "type": "list",
          "items": [
            "The Platform model. Amazon Bedrock adds no node: it bills per token."
          ]
        },
        {
          "type": "text",
          "content": "Claude Haiku 5.5 through the us. inference profile is $0.11 / $0.55 per 1M input / output tokens in us-east-1 (AWS Pricing API, 2026-12-13) — at roughly 15k input and 3k output tokens per AI draft (an estimate; measure yours from the usage ledger), about $0.003 a draft. Set PLATFORM_MODEL_MONTHLY_BUDGET_USD to have phase 5 create an AWS Budget on that spend. See The Platform model below."
        },
        {
          "type": "text",
          "content": "Node cost is the dominant, workload-dependent term: Karpenter scales nodes to fit scheduled pods, and the NodePool ceiling in cluster/nodepool.yaml (48 vCPU / 96Gi) is what bounds the worst case rather than the typical one."
        },
        {
          "type": "text",
          "content": "The Platform model (Amazon Bedrock)"
        },
        {
          "type": "text",
          "content": "The Platform model is the deployment's own model for Generate (pipeline), AI plugin drafts (plugin), Ask (ask-agent) and offers sentiment (message, scoring support-case messages as internal platform usage). It is Amazon Bedrock (provider platform-bedrock) on the deployment's IAM role, set in .env:"
        },
        {
          "type": "table",
          "headers": [
            "Setting",
            "AWS default",
            "Meaning"
          ],
          "rows": [
            [
              "PLATFORM_MODEL_ENABLED",
              "true",
              "false = no model of its own: every AI request names a provider and a key"
            ],
            [
              "AI_BEDROCK_PROFILES",
              "(empty)",
              "The inference profiles offered; the first is the default model. Empty = Haiku 5.5 + Sonnet 5.5 in AWS_REGION's geography (us., eu., apac.). global. is refused"
            ],
            [
              "PLATFORM_MODEL_SCHEDULE_ENABLED",
              "false",
              "false = the Platform model is available 24/7; true limits it to a weekly window"
            ],
            [
              "PLATFORM_MODEL_SCHEDULE_TIMEZONE / _UP / _DOWN",
              "commented examples: America/New_York, 45 7 * * 1-5, 0 17 * * 1-5",
              "The weekly window while the schedule is on, as M H * * <dow> with the same day field. _UP and _DOWN are required while it is on (the deploy stops with an error naming the missing one); _TIMEZONE unset = America/New_York"
            ],
            [
              "ASK_AGENT_SCHEDULE_ENABLED",
              "false",
              "Ask's own weekly window, beside the Platform model's: false = Ask is available 24/7; true = outside the window Ask takes no questions (503 ASK_SCHEDULED_OFF), while help topics stay available. Refused while ASK_AGENT_ENABLED=false or PLATFORM_MODEL_ENABLED=false (Ask answers only with the Platform model). Read by ask-agent only, through the ask-agent-schedule-env ConfigMap"
            ],
            [
              "ASK_AGENT_SCHEDULE_TIMEZONE / _UP / _DOWN",
              "commented examples: America/New_York, 0 8 * * 3,5, 0 17 * * 3,5 (Wednesday and Friday 08:00-17:00)",
              "Ask's window while its schedule is on, with the same rules as the Platform model's: _UP and _DOWN are required while it is on, and _TIMEZONE defaults to America/New_York"
            ],
            [
              "PLATFORM_MODEL_MONTHLY_BUDGET_USD",
              "(empty)",
              "An AWS Budget on Bedrock spend, alerting the alert email"
            ],
            [
              "OFFERS_SENTIMENT_ENABLED",
              "true",
              "false = message scores no support-case sentiment. Read by message only"
            ],
            [
              "OFFERS_SENTIMENT_MAX_PER_HOUR",
              "200",
              "The cap on messages scored per hour (a positive whole number). Read by message only"
            ]
          ]
        },
        {
          "type": "text",
          "content": "How the dashboard and the API pick a model follows from it. While the Platform model is available (enabled, and inside its window or with no schedule), it is the default in every picker and for every request that names no provider. While it is unavailable (disabled, or outside the window) there is no default: the user picks a provider (Anthropic, OpenAI, Google, xAI or Amazon Bedrock) and the key is the organization's saved key for that provider or one typed in; a request naming no provider is answered 409 AI_PROVIDER_REQUIRED (with resumesAt when it is only scheduled off). An organization's saved key is used only when the user picks that provider, and there is no failover between providers. See AI Generation."
        },
        {
          "type": "text",
          "content": "Setting it up."
        },
        {
          "type": "list",
          "items": [
            "Enable the Anthropic models once in the Bedrock console (Model access:"
          ]
        },
        {
          "type": "text",
          "content": "accept the agreement), and check their tokens-per-minute quota in Service Quotas is above 0 — a new account can show 0."
        },
        {
          "type": "list",
          "items": [
            "eks: leave PLATFORM_MODEL_ENABLED=true, optionally list"
          ]
        },
        {
          "type": "text",
          "content": "AI_BEDROCK_PROFILES and set PLATFORM_MODEL_MONTHLY_BUDGET_USD, then run setup (--from-phase 4 --to-phase 5 on a running cluster). Phase 5 (bin/bedrock-grant.sh) gives pipeline, plugin and ask-agent a Pod Identity role that may only bedrock:InvokeModel / bedrock:InvokeModelWithResponseStream on those profiles, and on the foundation models behind them only through them, so requests stay in the profile's geography. The profiles are resolved in .env's AWS_REGION. It creates the AWS Budget when the budget is set, removes it when unset, and shutdown.sh deletes it. With the model disabled, phase 5 revokes the grant. ec2: it is on by default at stack creation (bin/setup.sh, or --no-platform-model to turn it off; optionally --platform-model-budget <usd>). The template's WorkloadBedrockPolicy grants the same two statements to two workload roles, AskAgentAwsRole and PipelineAwsRole, never to the instance role; PlatformModelBudget is the AWS Budget. Neither ask-agent nor pipeline can reach the instance metadata service, which would hand them the WHOLE instance role (kms:Sign on the session-signing key, the admin-password secret). Instead the host, which holds the instance role, assumes each workload role for one hour and writes the credentials into the pod's ask-agent-aws-credentials / pipeline-aws-credentials Secret (bin/workload-credentials.sh: run by startup.sh before the apply, then every 30 minutes by pipeline-workload-credentials.timer), calling STS in .env's AWS_REGION. Each run tries STS up to three times, and a run that still fails is restarted every 5 minutes until one succeeds, so an STS outage only costs credentials if it outlasts the half hour the last ones have left; then Ask's calls fail (AskErrorRatioHigh, and BedrockProxyCallsFailing with unreachable). The pod reads them through AWS_CONFIG_FILE and credential_process, with AWS_EC2_METADATA_DISABLED=true; the Secret is mounted as a directory, so a refreshed one reaches a running pod within a minute or two and the SDK picks it up five minutes before the old one expires, with no restart. This is the shape eks gets from Pod Identity. bootstrap.sh writes the two role ARNs into .env (ASK_AGENT_AWS_ROLE_ARN, PIPELINE_AWS_ROLE_ARN). Check a refresh with systemctl list-timers pipeline-workload-credentials.timer and journalctl -u pipeline-workload-credentials.service. Plugin, which shares a network namespace with buildkitd running tenant RUN steps, has no role at all, so its Platform-model calls go through ask-agent's internal Bedrock proxy (PLATFORM_MODEL_BEDROCK_PROXY_URL, set by the deploy). platform, every target: platform reads PLATFORM_MODEL_ENABLED alone, by key from the same platform-model-env ConfigMap, because its /config offers Ask only while both ASK_AGENT_ENABLED and the Platform model are on; it holds no Bedrock grant. message, every target: message holds no AWS credentials (no Pod Identity, no instance metadata, its AWS keys pinned empty), so its offers-sentiment calls always go through the same ask-agent proxy (PLATFORM_MODEL_BEDROCK_PROXY_URL in its own platform-model-message-env ConfigMap); the network policy and the mesh admit message → ask-agent on port 3000."
        },
        {
          "type": "list",
          "items": [
            "Smoke check 5 (deploy/bin/post-provision-smoke.sh) makes a 5-token call"
          ]
        },
        {
          "type": "text",
          "content": "from inside ask-agent and warns on AccessDenied or a model that is not enabled."
        },
        {
          "type": "text",
          "content": "Turning it off. Set PLATFORM_MODEL_ENABLED=false and re-run the deploy; on eks, phase 5 revokes the grant."
        },
        {
          "type": "text",
          "content": "The schedule window. Off by default (PLATFORM_MODEL_SCHEDULE_ENABLED=false): the Platform model is available 24/7. With the schedule on, pipeline, plugin, ask-agent and message refuse new Platform-model requests outside the window: a request naming no provider gets 409 AI_PROVIDER_REQUIRED with resumesAt, one naming the Platform model gets 503 PLATFORM_MODEL_SCHEDULED_OFF. Organizations' own keys keep working. Bedrock bills per token, so the window limits when the model may be used, not what it costs while idle; nothing is scaled. See Environment Variables."
        },
        {
          "type": "text",
          "content": "The quota cost. Every model counts 1 aiCalls unit unless AI_MODEL_WEIGHTS says otherwise, and the shipped .env.example sets {\"sonnet\":3}: a Sonnet call reserves 3, Haiku 1. An Ask agent turn that drafts reserves the turn plus each delegated generation. Check the tiers in Quotas fit, and watch AiCallsQuotaDenialsHigh."
        },
        {
          "type": "text",
          "content": "Rolling out. Deploy with a monthly budget set, confirm smoke check 5 passes, then watch the Platform-model alerts (AIProviderErrorBurst, AskErrorRatioHigh, both filtered on key_source=\"platform\") and the budget for a week."
        },
        {
          "type": "text",
          "content": "Expanding EKS Storage"
        },
        {
          "type": "text",
          "content": "pb-ebs PVCs (postgres / mongodb / prometheus / …): the gp3 StorageClass allows volume expansion, so grow a volume by raising the PVC request and letting the EBS CSI driver expand it online:"
        },
        {
          "type": "code",
          "content": "kubectl patch pvc postgres-data -n pipeline-builder \\\n  -p '{\"spec\":{\"resources\":{\"requests\":{\"storage\":\"30Gi\"}}}}'\n# the EBS CSI driver expands the volume + filesystem online (gp3) — no pod restart needed",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "pb-efs (plugin build uploads) — no expansion needed: EFS is elastic and grows automatically. (The registry, Loki, and message attachments now live in RustFS (this target's S3-compatible object store), not EFS — the registry is stateless S3, Loki ships chunks/index to S3; only plugin build uploads still use pb-efs.) Cap object-store growth via bucket lifecycle rules + Loki retention_period; check EFS usage via aws efs describe-file-systems."
        },
        {
          "type": "text",
          "content": "Cluster capacity: node capacity is managed by Karpenter (Auto Mode) — it provisions and removes EC2 nodes to fit scheduled pods, so there is no instance to resize."
        },
        {
          "type": "text",
          "content": "EKS vs the other k8s targets"
        },
        {
          "type": "text",
          "content": "EKS reuses the same Kubernetes manifests as minikube/ec2, with these AWS-managed substitutions:"
        },
        {
          "type": "table",
          "headers": [
            "minikube / ec2",
            "EKS"
          ],
          "rows": [
            [
              "hostPath volumes",
              "EBS (RWO) + EFS (RWX) PVCs via CSI"
            ],
            [
              "NodePort + iptables bridge",
              "ALB Ingress (target-type: ip → nginx:8080)"
            ],
            [
              "Single node",
              "Karpenter-scaled EC2 nodes (Auto Mode)"
            ],
            [
              "EC2 instance role (SES); ask-agent / pipeline workload roles via a host-refreshed Secret",
              "EKS Pod Identity association"
            ],
            [
              "Self-managed addons",
              "Auto Mode: AWS LB Controller, EBS CSI, CoreDNS built in (EFS CSI added)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Scripts"
        },
        {
          "type": "text",
          "content": "All in deploy/aws/eks/bin/. Run from your local machine (or via infra provision)."
        },
        {
          "type": "table",
          "headers": [
            "Script",
            "Purpose"
          ],
          "rows": [
            [
              "setup.sh",
              "Full deploy, phases 1-10: cluster → EFS → ACM → secrets → IAM → operators + mesh → manifests → Route 53 → init → smoke checks (--from-phase / --to-phase / --only-phase)"
            ],
            [
              "startup.sh",
              "Phases 4-8 only: re-apply secrets, IAM, operators, workloads and the Route 53 alias after a config or image change"
            ],
            [
              "shutdown.sh",
              "Teardown: Ingress/ALB → Route 53 → EFS → cluster → ACM cert"
            ],
            [
              "backup.sh / restore.sh",
              "Database backup and restore (wrappers over deploy/bin/backup.sh / restore.sh; see Deploy Operations)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Monitoring"
        },
        {
          "type": "code",
          "content": "# Pod / service status\nkubectl get pods,svc -n pipeline-builder\n\n# Tail logs for a service\nkubectl logs -f deploy/nginx -n pipeline-builder",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "TLS Renewal"
        },
        {
          "type": "text",
          "content": "The ACM cert is DNS-validated and auto-renews — nothing to do (ACM rotates it as long as the validation CNAME stays in the hosted zone). The ALB Ingress picks up the renewed cert automatically."
        },
        {
          "type": "text",
          "content": "Teardown"
        },
        {
          "type": "code",
          "content": "cd deploy/aws/eks\nbash bin/shutdown.sh --cluster-name pipeline-builder --region us-east-1 \\\n  --domain pipeline.example.com --hosted-zone-id Z123 --yes",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Deletes the Ingress/ALB, the Route 53 alias, the EFS filesystem, the cluster (eksctl delete cluster), and the ACM cert — in dependency order."
        },
        {
          "type": "note",
          "content": "EBS volumes on the pb-ebs (Retain) StorageClass are not auto-deleted (they're reported at the end). Remove leftovers manually if you don't need the data."
        }
      ],
      "anchor": "eks",
      "subAnchors": [
        "prerequisites-1",
        "deploy-1",
        "parameters-1",
        "deployment-mode-deploy-mode-1",
        "phases",
        "post-deploy-1",
        "storage-requirements-1",
        "the-platform-model-amazon-bedrock",
        "expanding-eks-storage",
        "eks-vs-the-other-k8s-targets",
        "scripts-1",
        "monitoring",
        "tls-renewal",
        "teardown-1"
      ]
    },
    {
      "id": "email-ses",
      "title": "Email (SES)",
      "blocks": [
        {
          "type": "text",
          "content": "The platform sends transactional email (invitations, email verification, password resets) via Amazon SES. It's enabled by default — every AWS deploy provisions it; pass --no-email to skip it:"
        },
        {
          "type": "code",
          "content": "# EC2 — SES is provisioned by default\nbash bin/setup.sh --key-pair my-keypair --domain pipeline.example.com \\\n  --hosted-zone-id Z123 --ghcr-token ghp_xxx\n\n# EKS — pass --no-email to opt out\nbash bin/setup.sh --domain pipeline.example.com \\\n  --hosted-zone-id Z123 --ghcr-token ghp_xxx --no-email",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "By default the deploy wires up everything in one shot:"
        },
        {
          "type": "list",
          "items": [
            "Identity (Easy DKIM): creates an SES domain identity for --domain and"
          ]
        },
        {
          "type": "text",
          "content": "publishes its 3 DKIM CNAMEs to your Route 53 zone, so the domain self-verifies — no manual click. (EC2: in template.yaml; EKS: setup.sh Phase 5 via aws sesv2.) The CNAMEs always go to the public hosted zone, so this works in private mode too. Pass --no-create-ses-identity if the domain is already a verified SES identity in this account."
        },
        {
          "type": "list",
          "items": [
            "Permission: grants ses:SendEmail and ses:SendRawEmail on identity/*"
          ]
        },
        {
          "type": "text",
          "content": "and the configuration set, with a ses:FromAddress condition equal to the From address — that condition is what scopes it (not AmazonSESFullAccess). On EC2 it goes to the instance role (the platform pod reaches it over IMDS; metadata hop limit is already 2); on EKS to an EKS Pod Identity association for the platform ServiceAccount. No access keys are created or stored. Each part is required: the platform sends through nodemailer's SES transport, which SES authorizes as SendRawEmail; SES checks every identity on a message, and in the sandbox that includes each recipient's; and every send routes through the configuration set."
        },
        {
          "type": "list",
          "items": [
            "App config: sets EMAIL_ENABLED=true, EMAIL_PROVIDER=ses,"
          ]
        },
        {
          "type": "text",
          "content": "SES_REGION=<deploy region>, EMAIL_FROM=noreply@<domain>, EMAIL_FROM_NAME=pipeline-builder, SES_CONFIGURATION_SET. Override the sender with --email-from / --email-from-name."
        },
        {
          "type": "table",
          "headers": [
            "Flag",
            "Default",
            "Purpose"
          ],
          "rows": [
            [
              "--no-email",
              "—",
              "Skip SES (it is provisioned by default: identity + DKIM + role grant + app env)"
            ],
            [
              "--email-from",
              "noreply@<domain>",
              "From address SES sends as"
            ],
            [
              "--email-from-name",
              "pipeline-builder",
              "Display name on outbound email"
            ],
            [
              "--no-create-ses-identity",
              "—",
              "Skip identity creation when --domain is already a verified SES identity in this account/region (avoids a \"already exists\" rollback); IAM + env are still wired"
            ],
            [
              "--alert-email",
              "—",
              "Subscribe this address to the bounce/complaint SNS topic (you must confirm the email AWS sends)"
            ]
          ]
        },
        {
          "type": "note",
          "content": "Region matters: the SES identity is regional and must match the deploy region. The deploy pins SES_REGION to it automatically (EC2 derives it from the stack region in bootstrap.sh, not the static .env default)."
        },
        {
          "type": "text",
          "content": "Verification & the SES sandbox"
        },
        {
          "type": "text",
          "content": "Two things happen after the stack completes, and both need your attention:"
        },
        {
          "type": "list",
          "items": [
            "DKIM verification is asynchronous — Route 53 → SES propagation takes"
          ]
        },
        {
          "type": "text",
          "content": "minutes to hours. Sends before the domain verifies fail gracefully (the platform logs it and continues). Check status at SES console → Verified identities."
        },
        {
          "type": "list",
          "items": [
            "New SES accounts are sandboxed — you can only send to verified"
          ]
        },
        {
          "type": "text",
          "content": "recipients, max 200/day. To send to arbitrary users, request production access (SES console → Account dashboard). CloudFormation can't do this for you. To smoke-test while sandboxed, verify a real recipient address — never admin@internal (it bounces, and sandbox bounces hurt the reputation AWS reviews for production approval)."
        },
        {
          "type": "text",
          "content": "Bounce & complaint tracking"
        },
        {
          "type": "text",
          "content": "SES enforces sender reputation at the account level — above ~5% bounce or ~0.1% complaint it puts the account under review and can pause all sending (including password resets). To make that visible instead of a silent outage, the deploy provisions a configuration set that every send routes through (SES_CONFIGURATION_SET on the platform), with an SNS topic receiving every bounce, complaint, and reject (pipeline-builder-email-events on EC2; <cluster-name>-email-events on EKS)."
        },
        {
          "type": "text",
          "content": "Pass --alert-email you@example.com to subscribe an address at deploy time (confirm the subscription email AWS sends), or subscribe the topic later from the console. Without a subscription the topic still collects events — you just won't be alerted. Reputation rates are also on the SES console Account dashboard."
        },
        {
          "type": "text",
          "content": "Going to production"
        },
        {
          "type": "text",
          "content": "The deploy leaves SES verified but sandboxed. These steps finish the job; do 1–6 before requesting production access, because AWS weighs bounce handling and domain authentication when it reviews the request. REGION, TOPIC_ARN and the addresses are yours to substitute."
        },
        {
          "type": "list",
          "items": [
            "A mailbox on your domain. SES sends; it is not a mailbox. Verification"
          ]
        },
        {
          "type": "text",
          "content": "links, SNS confirmations and DMARC reports all need an address that receives mail, so point the domain's MX at a mail host (Zoho Mail, Google Workspace, Microsoft 365, …) and publish its SPF and DKIM records. Amazon WorkMail is not an option for new setups: it took no new customers after April 30, 2026 and reaches end of support on March 31, 2027. The mail host's SPF lives on the root domain; SES's lives on its own MAIL FROM subdomain (step 2), so the two never conflict."
        },
        {
          "type": "list",
          "items": [
            "Custom MAIL FROM — aligns SPF with your domain:"
          ]
        },
        {
          "type": "code",
          "content": "aws sesv2 put-email-identity-mail-from-attributes --email-identity <domain> \\\n  --mail-from-domain mail.<domain> --behavior-on-mx-failure USE_DEFAULT_VALUE --region REGION",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "then publish mail.<domain> MX 10 feedback-smtp.REGION.amazonses.com and mail.<domain> TXT \"v=spf1 include:amazonses.com ~all\"."
        },
        {
          "type": "list",
          "items": [
            "DMARC — _dmarc.<domain> TXT \"v=DMARC1; p=none; rua=mailto:<you>@<domain>\"."
          ]
        },
        {
          "type": "text",
          "content": "Easy DKIM already aligns, so this passes from day one; tighten to p=quarantine after a few weeks of clean reports."
        },
        {
          "type": "list",
          "items": [
            "Verify a real recipient for sandbox testing:"
          ]
        },
        {
          "type": "text",
          "content": "aws sesv2 create-email-identity --email-identity <you>@<domain> --region REGION. To resend the link for a pending address, use the v1 API: aws ses verify-email-identity --email-address <you>@<domain>."
        },
        {
          "type": "list",
          "items": [
            "Subscribe and confirm bounce alerts."
          ]
        },
        {
          "type": "code",
          "content": "aws sns subscribe --topic-arn TOPIC_ARN --protocol email \\\n  --notification-endpoint <you>@<domain> --region REGION",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Click the confirmation link. Re-running subscribe for an address that is still pending does not reliably resend it, and a pending subscription cannot be deleted (it expires after 3 days). Use Request confirmation on the subscription in the SNS console, or subscribe a plus-address (<you>+alerts@<domain>) if your mail host supports sub-addressing."
        },
        {
          "type": "list",
          "items": [
            "A public privacy policy on your site. Reviewers look for one; link it in"
          ]
        },
        {
          "type": "text",
          "content": "the request."
        },
        {
          "type": "list",
          "items": [
            "Request production access (SES console → Account dashboard, or"
          ]
        },
        {
          "type": "text",
          "content": "aws sesv2 put-account-details --production-access-enabled --mail-type TRANSACTIONAL …). The first answer is often an automated \"needs more information\" asking for: website URL, email type, expected volume, how recipients opt in, bounce and complaint handling, and a sample email. Reply on the case in Support Center — replying to the notification email bounces, because it comes from a no-reply address — and do not submit a second request. AWS uses the volume you give to set your initial sending quota, so give a realistic transactional estimate; you can request an increase later."
        },
        {
          "type": "note",
          "content": "Superadmin email. If you replace admin@internal in BOOTSTRAP_SUPERADMIN_EMAILS with a real address so notifications reach a person, add it rather than replacing (fresh installs need admin@internal), and register that account yourself first: any account that registers with a listed email is promoted to superadmin on registration."
        }
      ],
      "anchor": "email-ses",
      "subAnchors": [
        "verification-the-ses-sandbox",
        "bounce-complaint-tracking",
        "going-to-production"
      ]
    },
    {
      "id": "post-deploy-steps",
      "title": "Post-Deploy Steps",
      "blocks": [
        {
          "type": "text",
          "content": "After deploying (EC2 or EKS), complete these steps to initialize the platform and enable reporting."
        },
        {
          "type": "text",
          "content": "1. Initialize the Platform"
        },
        {
          "type": "text",
          "content": "Register the admin user and load pre-built plugins and sample pipeline templates:"
        },
        {
          "type": "code",
          "content": "cd deploy\n\n# Prompts for build strategy + categories. Admin creds come from PLATFORM_IDENTIFIER /\n# PLATFORM_PASSWORD (defaulting if unset — export real values on ec2/eks)\nbash bin/init-platform.sh ec2         # EC2 (resolves URL from the pipeline-builder stack)\nbash bin/init-platform.sh eks         # EKS (port-forwards svc/nginx via kubectl)\nbash bin/init-platform.sh docker       # Docker Compose\nbash bin/init-platform.sh minikube    # Minikube\n\n# Non-interactive\nexport PLATFORM_BASE_URL=https://pipeline.example.com\nexport PLATFORM_IDENTIFIER=admin@internal\nexport PLATFORM_PASSWORD='<a strong secret you generate>'\nbash bin/init-platform.sh ec2\n\n# Non-interactive with prebuilt images\nPLUGIN_BUILD_STRATEGY=prebuilt bash bin/init-platform.sh ec2\n\n# Non-interactive with prebuilt + specific categories\nPLUGIN_BUILD_STRATEGY=prebuilt PLUGIN_CATEGORY=infrastructure,language bash bin/init-platform.sh ec2\n\n# Control upload parallelism (default: 4, auto-lowered to 1 for prebuilt)\nPARALLEL_JOBS=2 bash bin/init-platform.sh docker\n\n# Force rebuild all prebuilt images even if image.tar exists\nPLUGIN_BUILD_STRATEGY=prebuilt FORCE_REBUILD=true bash bin/init-platform.sh ec2\n\n# Force a from-scratch rebuild of the base images AND the CodeBuild bootstrap\n# image, bypassing the docker-cache / registry-tag skips (equivalent to\n# FORCE_REBUILD=true plus --force/FORCE_PUSH on the bootstrap build)\nbash bin/init-platform.sh --force ec2\n\n# Clean up plugin.zip and image.tar after upload (reclaim disk space)\n./deploy/bin/init-platform.sh --cleanup docker\n./deploy/bin/load-plugins.sh --rebuild --cleanup\n\n# EC2 with sudo (required for minikube user context)\nsudo -u minikube PLATFORM_BASE_URL=https://your-ip bash /opt/pipeline/pipeline-builder/deploy/bin/init-platform.sh ec2\nsudo -u minikube PLATFORM_BASE_URL=https://your-ip bash /opt/pipeline/pipeline-builder/deploy/bin/init-platform.sh --cleanup ec2",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "init-platform.sh does: health check → register admin → login → select build strategy → load plugins → load pipelines."
        },
        {
          "type": "text",
          "content": "Environment Variables"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "PLATFORM_BASE_URL",
              "auto-detected",
              "Platform API URL (skips CloudFormation lookup when set)"
            ],
            [
              "PLATFORM_IDENTIFIER",
              "admin@internal",
              "Admin email"
            ],
            [
              "PLATFORM_PASSWORD",
              "Pipeline-Builder-Dev-2026! (local targets only)",
              "Admin password. The dev default is REFUSED on ec2/eks — set a strong secret there."
            ],
            [
              "PLUGIN_BUILD_STRATEGY",
              "build_image",
              "build_image or prebuilt"
            ],
            [
              "PLUGIN_CATEGORY",
              "all",
              "Comma-separated categories (e.g., language,security)"
            ],
            [
              "PARALLEL_JOBS",
              "4 (1 for prebuilt)",
              "Upload concurrency. Passed through to load-plugins.sh. Override with --parallel N on CLI."
            ],
            [
              "FORCE_REBUILD",
              "false",
              "Force rebuild all prebuilt image.tar files"
            ],
            [
              "PLUGIN_S3_CLEAR",
              "false",
              "Clear S3 bucket before upload (S3 strategy only)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Use --cleanup flag on init-platform.sh or load-plugins.sh to remove plugin.zip and image.tar files after upload. Useful on EC2 where prebuilt images can consume 25-75GB of disk."
        },
        {
          "type": "text",
          "content": "Use --force on init-platform.sh to rebuild the base images and the non-managed plugin images from scratch, ignoring the docker-cache / registry-tag idempotency skips (drives FORCE_REBUILD). Use it after changing a base Dockerfile, when the cached tag would otherwise be reused. It never rebuilds the managed toolchain images (pipeline-bootstrap, cdk-synth): a version of those is immutable, so a change ships as a new release (below)."
        },
        {
          "type": "table",
          "headers": [
            "Script",
            "Purpose"
          ],
          "rows": [
            [
              "init-platform.sh",
              "Register admin + select build strategy + load plugins + pipelines (interactive)"
            ],
            [
              "build-plugin-images.sh",
              "Base images, then the managed toolchain release (pipeline-bootstrap + cdk-synth), then plugin images (prebuilt strategy); --only <names> builds just those"
            ],
            [
              "load-plugins.sh",
              "Upload plugins from deploy/plugins/"
            ],
            [
              "load-templates.sh",
              "Upload pipeline templates from deploy/samples/templates/"
            ],
            [
              "test-plugins.sh",
              "Validate plugin specs and Dockerfiles"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Build the managed toolchain release"
        },
        {
          "type": "text",
          "content": "The managed toolchain release is two plugins with one version: pipeline-bootstrap (the CodeBuild runtime for the synth step and for any step whose own image isn't resolved — Node, AWS CLI v2 and the pinned pipeline-manager, AWS CDK CLI and cdk-assets) and cdk-synth, built FROM it by digest. Both live in deploy/toolchain/, the release's own source root beside the plugin catalog (deploy/plugins/). init-platform.sh builds and uploads them on every install; run the build directly to publish a newer release into a running deployment:"
        },
        {
          "type": "note",
          "content": "Synth bundles nothing: every plugin is resolved by the CLI before cdk synth runs, so the bootstrap image needs only the AWS CDK CLI, cdk-assets and pipeline-manager (no Docker-in-Docker). If you instead run cdk synth / pipeline deploy on your own machine, only cdk must be on PATH. See Pipeline Manager → local deploy prerequisites."
        },
        {
          "type": "code",
          "content": "cd deploy/bin\n\n# Build the release: the bootstrap (grype-gated, pushed to library/), then\n# cdk-synth FROM it by digest — and save both image.tars\nDEPLOY_TARGET=ec2 ./build-plugin-images.sh --only pipeline-bootstrap,cdk-synth\n\n# Upload both halves (pipeline-bootstrap first)\nDEPLOY_TARGET=ec2 ./load-plugins.sh --category toolchain",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "What a release is. The version in both specs is the release version, its own semver; toolchain (the pinned tool versions) and sourceDigest (a hash of both directories' build inputs) sit in the bootstrap spec. All three are generated by deploy/bin/sync-image-tags.sh --toolchain-only, which bumps the patch of both specs whenever the build inputs change — a pipeline-manager release, a Renovate node: digest bump, a cdk-synth edit. Bump minor or major by hand, in both specs together."
        },
        {
          "type": "text",
          "content": "The deploy-job protocol. cdk-synth's spec carries metadata pb:deploy-job:protocol: the deploy-job protocol its bundled pipeline-manager speaks (pipeline-manager pipeline deploy-job --protocol, api-core DEPLOY_JOB_PROTOCOL_VERSION). The upload records it on the release, and a release without it cannot deploy a pipeline through a connector (TOOLCHAIN_TOO_OLD_FOR_DEPLOY). build-plugin-images.sh runs the built cdk-synth image with that command and fails the build when it prints anything else; the key is not in sourceDigest (it changes only with a pipeline-manager release, which already makes a new release). Change it only with the CLI."
        },
        {
          "type": "text",
          "content": "A version is immutable. The build refuses to re-push a published library/pipeline-bootstrap:<version> with different bits, --force never rebuilds a managed image in place, and PIPELINE_MANAGER_VERSION overrides are ignored — so a version always names the same bits and the same toolchain. To change anything, produce a new release. Uploading a release never makes it the platform default."
        },
        {
          "type": "text",
          "content": "Environment variables"
        },
        {
          "type": "table",
          "headers": [
            "Variable",
            "Default",
            "Description"
          ],
          "rows": [
            [
              "DEPLOY_TARGET",
              "docker",
              "Push transport: docker \\",
              "minikube \\",
              "ec2 \\",
              "eks. ec2/minikube push via a kubectl run crane pod."
            ],
            [
              "PUBLISH_PLATFORM",
              "host arch (docker/minikube), linux/amd64 (AWS)",
              "Build/push platform for every image, the bootstrap included; set linux/arm64 for an all-Graviton stack."
            ],
            [
              "BOOTSTRAP_SCAN",
              "true when grype is on PATH",
              "Grype-gate the bootstrap before publishing."
            ],
            [
              "GRYPE_FAIL_ON",
              "critical",
              "Severity of a fixable finding that blocks publishing."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Run it on the EC2 instance — the ec2 transport runs a kubectl run crane pod, so it needs both Docker and a kubeconfig that reaches the cluster. Two gotchas:"
        },
        {
          "type": "list",
          "items": [
            "Don't run the whole script under sudo. sudo runs as root, whose $HOME has no kubeconfig, so the publish fails with \"the deploy-bootstrap service key was not found … Available contexts: (none)\". Instead grant your user Docker access and run without sudo:"
          ]
        },
        {
          "type": "code",
          "content": "sudo usermod -aG docker \"$(whoami)\" && newgrp docker\nDEPLOY_TARGET=ec2 ./build-plugin-images.sh --only pipeline-bootstrap,cdk-synth",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "If you must use sudo, hand root the kubeconfig + context explicitly:"
        },
        {
          "type": "code",
          "content": "sudo KUBECONFIG=/home/minikube/.kube/config KUBECTL_CONTEXT=pipeline-builder \\\n  DEPLOY_TARGET=ec2 ./build-plugin-images.sh --only pipeline-bootstrap,cdk-synth",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "(Find the context name with kubectl config get-contexts; default is pipeline-builder.)"
        },
        {
          "type": "list",
          "items": [
            "After a fresh deploy (which generates a new user-token signing key), re-run infra store-token before publishing — otherwise the crane push / CodeBuild image pull can 401.",
            "Re-run it for ALL FOUR credentials — the platform one, --scope registry:push (what CodeBuild presents to the registry), --scope pipeline_registry:write (what the synth registers its step manifest with) and --scope reporting:ingest (what the event Lambda reads). Each is a separate service account with only the authority its job needs; see Authentication → Stored machine credentials (AWS). Each secret holds an opaque pb_sa_… key in its password field — the full procedure, including the ordering that matters, is in Access Keys and Machine Credentials."
          ]
        },
        {
          "type": "text",
          "content": "2. Store Service Credentials"
        },
        {
          "type": "text",
          "content": "The Lambdas and CodeBuild read service-account keys from Secrets Manager — machine identities owned by the org, not a person's token. infra store-token provisions the account and issues the key:"
        },
        {
          "type": "code",
          "content": "# First sign in (browser device flow — prints a code, no password on the CLI).\n# The session is stored per-platform, so store-token picks it up automatically.\npipeline-manager auth login --no-verify-ssl\n\n# Issuing a service-account key is step-up gated. In a terminal, store-token asks\n# you to approve in the browser (--step-up auto, the default); in CI export\n# PLATFORM_PASSWORD (keep it out of shell history). --step-up totp prompts for an\n# authenticator code instead.\nexport PLATFORM_PASSWORD='…'\n\n# 1. The org's platform automation credential (synth/deploy, plugin lookup,\n#    run-time vulnerability check — the Pipeline Automation Role, not org admin)\npipeline-manager infra store-token --expires-days 30 --region us-east-1\n\n# 2. The CI registry credential CodeBuild presents as Basic auth (REQUIRED:\n#    synth wires this secret into every build image's pull credentials)\npipeline-manager infra store-token --scope registry:push --region us-east-1\n\n# 3. The pipeline-registration credential (the synth registers its step manifest;\n#    without it the synth skips registering and warns)\npipeline-manager infra store-token --scope pipeline_registry:write --region us-east-1\n\n# 4. The event-ingestion credential\npipeline-manager infra store-token --scope reporting:ingest --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Each run writes its own secret (rotation is the account connector's, below):"
        },
        {
          "type": "table",
          "headers": [
            "Secret",
            "Service account",
            "Authority"
          ],
          "rows": [
            [
              "pipeline-builder/{orgId}/platform",
              "platform-automation",
              "Pipeline Automation Role (unscoped key)"
            ],
            [
              "pipeline-builder/{orgId}/registry-push",
              "registry-push",
              "registry:push key scope, no Role"
            ],
            [
              "pipeline-builder/{orgId}/pipeline-registry-write",
              "pipeline-register",
              "Pipeline Registration Role (unscoped key)"
            ],
            [
              "pipeline-builder/{orgId}/reporting-ingest",
              "reporting-ingest",
              "reporting:ingest key scope, no Role"
            ]
          ]
        },
        {
          "type": "text",
          "content": "See Permissions → Automation service accounts."
        },
        {
          "type": "note",
          "content": "On a headless host with no browser, export PLATFORM_IDENTIFIER / PLATFORM_PASSWORD instead: store-token still has a non-interactive password login of its own for exactly that case (it is provisioning a machine credential, with nobody present to approve anything). Without a terminal, PLATFORM_PASSWORD is also the step-up factor; an account with no password issues the key on the Service accounts page and hands it over with --from-key - (no step-up needed)."
        },
        {
          "type": "text",
          "content": "infra store-token only writes the secret. Its rotation is the account connector's key renewal (infra setup-account, below): a scheduled Lambda in the connector's stack that rotates, daily, every credential of the organization stored in the connector's home region — platform, registry-push, pipeline-registry-write and reporting-ingest, whichever exist. It mints a sibling key on the same account, writes it to the secret, and only then retires its predecessor — in that order, so a failure at any step leaves a working credential behind; each credential is rotated on its own, so one failing never stops the others. After storing a NEW credential, re-run setup-account so the renewal picks it up. Without a connector, re-run store-token before the key expires (audit tokens warns you in advance). See Authentication → Self-rotation."
        },
        {
          "type": "text",
          "content": "3. Set up the account connector (reporting)"
        },
        {
          "type": "text",
          "content": "EventBridge reporting is part of the account connector — one stack per AWS account and organization that also holds the request handler the platform runs and deploys through, and the key renewal. For a reporting-only connector (--no-runner, nothing run or deployed through it yet):"
        },
        {
          "type": "code",
          "content": "export PLATFORM_BASE_URL=https://pipeline.example.com\n\npipeline-manager infra store-token --scope reporting:ingest --region us-east-1\npipeline-manager infra setup-account --region us-east-1 --no-runner   # add --dora for DORA lead time",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "setup-account refuses reporting until the reporting:ingest key exists — the reporting service accepts events only from that scope. Its stack (pipeline-builder-reporting-<orgId> reporting-only, or a full connector's pipeline-builder-runner-<connectorId>) contains:"
        },
        {
          "type": "list",
          "items": [
            "an EventBridge rule matching CodePipeline pipeline, stage and action state changes of"
          ]
        },
        {
          "type": "text",
          "content": "the allowlisted pipeline-name prefixes only (--allowed-prefixes, EventBridge prefix matching on detail.pipeline), so pipelines the platform does not own never leave the account;"
        },
        {
          "type": "list",
          "items": [
            "an encrypted SQS queue and dead-letter queue (TLS-only; only the rule may send);",
            "the events Lambda (bundled in the pipeline-manager release — nothing is downloaded at"
          ]
        },
        {
          "type": "text",
          "content": "setup) that reads the reporting-ingest secret and POSTs events to the reporting API, with capped concurrency and partial batch failures, stamping an SSM parameter with the time it last delivered an event (the connector's health ping reports it, and the Account connectors page shows \"Reporting: last event N min ago · M failed\");"
        },
        {
          "type": "list",
          "items": [
            "in every other --regions region, a small forwarder stack"
          ]
        },
        {
          "type": "text",
          "content": "(pipeline-builder-forwarder<suffix>) sending that region's events to the home region's bus."
        },
        {
          "type": "list",
          "items": [
            "three CloudWatch alarms on the reporting path: RefusedEvents (a metric filter on the"
          ]
        },
        {
          "type": "text",
          "content": "events Lambda's log counts \"Reporting ingest refused an event\"; any refusal in 5 minutes alarms), the events Lambda's Errors (3 of 3 five-minute periods) and the dead-letter queue's oldest message passing the Lambda's 6-hour redrive ceiling (the Lambda stops redriving it; inspect with pipeline-manager infra redrive-events --peek <n>). Missing data counts as healthy. --alarm-topic <sns-arn> sends them to an SNS topic you own (it needs reporting); without it they only show in the CloudWatch console. The credentials that run setup-account also need cloudwatch:PutMetricAlarm / DeleteAlarms and logs:PutMetricFilter / DeleteMetricFilter, and a connector with --self-upgrade has them on its upgrade role."
        },
        {
          "type": "text",
          "content": "What is (and isn't) forwarded to the platform"
        },
        {
          "type": "text",
          "content": "The Lambda runs inside your AWS account and forwards only pipeline-execution telemetry — enough to compute success rates, stage/action timing, and DORA metrics."
        },
        {
          "type": "text",
          "content": "Not forwarded — stays in your AWS account:"
        },
        {
          "type": "list",
          "items": [
            "Your AWS account number — explicitly stripped from every event (delete detail.account).",
            "The pipeline ARN (arn:aws:codepipeline:<region>:<account>:<name>) — built only as a"
          ]
        },
        {
          "type": "text",
          "content": "transient handle to resolve the pipeline's pb.pipeline-id tag via codepipeline:ListTagsForResource, then discarded; never stored or sent."
        },
        {
          "type": "list",
          "items": [
            "AWS credentials / IAM and any account-identifying details."
          ]
        },
        {
          "type": "text",
          "content": "The platform stores no AWS account id anywhere (schemas, JWTs, and APIs are account-id-free by design), so there is nothing to mask."
        },
        {
          "type": "text",
          "content": "Forwarded payload (POST /api/reports/events, batched):"
        },
        {
          "type": "table",
          "headers": [
            "Field",
            "Notes"
          ],
          "rows": [
            [
              "pipelineId",
              "The platform pipeline id (from the pb.pipeline-id tag) — not the ARN"
            ],
            [
              "eventSource / eventType",
              "codepipeline · PIPELINE/STAGE/ACTION"
            ],
            [
              "status",
              "CodePipeline state (SUCCEEDED/FAILED/…)"
            ],
            [
              "executionId · stageName · actionName",
              "Execution GUID + stage/action names"
            ],
            [
              "errorMessage",
              "Human-readable failure summary (capped), on failures"
            ],
            [
              "startedAt · completedAt · durationMs",
              "Timing"
            ],
            [
              "commitSha · commitRef · commitTimestamp · commitCount",
              "Source revision + commit time/count for measured lead time (DORA), when --dora is enabled"
            ],
            [
              "environment",
              "The deploy stage's env, from the pipeline's pb.deploys tag"
            ],
            [
              "detail",
              "Raw CodePipeline event detail with account removed (log URL / error code for drill-down)"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Reference: @pipeline-builder/pipeline-events."
        },
        {
          "type": "text",
          "content": "4. Verify Reporting"
        },
        {
          "type": "code",
          "content": "# Check the connector's stack (reporting-only shown; with a runner: pipeline-builder-runner-<connectorId>)\naws cloudformation describe-stacks --stack-name pipeline-builder-reporting-<orgId> \\\n  --query 'Stacks[0].StackStatus' --output text\n\n# Check the rule and the events Lambda (their names end with the connector's suffix)\naws events describe-rule --name pipeline-builder-events-<orgId>\naws lambda get-function --function-name pipeline-builder-events-<orgId> --query 'Configuration.LastModified'",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The Account connectors page shows each connector's reporting line (EventBridge reporting health) once the connector has its request handler (a full connector, not --no-runner)."
        },
        {
          "type": "text",
          "content": "How Reporting Works"
        },
        {
          "type": "code",
          "content": "Synth  → CDK tags the CodePipeline `pb.pipeline-id=<pipelineId>` (+ `pb.deploys`) (stable, set at creation)\nDeploy → pipeline-manager registers the pipeline (by pipelineId) in pipeline_registry\nExecute → CodePipeline runs → EventBridge captures state changes\nIngest  → SQS → Lambda resolves the pb.pipeline-id tag → POST /api/reports/events (keyed by pipelineId, + the event's region)\nStore   → Reporting API matches the registry by pipelineId → inserts into pipeline_events\n          (no row: the pipeline service registers a live, same-org pipeline on this first event, then the events are stored)\nView    → Dashboard Reports page or GET /api/reports/..."
        },
        {
          "type": "note",
          "content": "The pipeline ARN and AWS account number never leave AWS — the Lambda attributes events via the pipeline's pb.pipeline-id tag (= the opaque pipelineId), so nothing sensitive is stored and there is no masking key to manage. The Lambda's execution role needs codepipeline:ListTagsForResource, and codepipeline:GetPipelineExecution for DORA lead time (CodePipeline's deploy-stage events carry no commit, so the Lambda reads the execution's source revision)."
        },
        {
          "type": "note",
          "content": "Plugin Docker builds are captured automatically by the plugin service (no EventBridge needed)."
        },
        {
          "type": "text",
          "content": "Drift Detection (audit stacks)"
        },
        {
          "type": "text",
          "content": "The pipeline_registry table is written when pipeline-manager pipeline deploy succeeds, by Register deployment, and on a deployed pipeline's first event when it has no row (first-event self-registration, see DORA metrics → Registration). CloudFormation stacks can be created or destroyed outside of that path — manual aws cloudformation delete-stack, console operations, side-channel deploys — and over time the registry can drift from reality."
        },
        {
          "type": "text",
          "content": "The audit stacks command joins your org's registry rows for ONE region (every page of them) against the live CloudFormation stacks in that region whose stack tags include pipeline-builder (the PipelineBuilder construct puts pipeline-builder, OrgId and pb.pipeline-id on the stack itself), skipping stacks tagged with another OrgId. It surfaces two categories of drift:"
        },
        {
          "type": "table",
          "headers": [
            "Finding",
            "Meaning",
            "Typical cause"
          ],
          "rows": [
            [
              "Orphaned stack",
              "Tagged stack exists in CloudFormation, but no matching row in pipeline_registry",
              "Pipeline was deleted from the dashboard but the CDK stack stayed in AWS"
            ],
            [
              "Missing stack",
              "Registry row exists, but no matching CloudFormation stack",
              "Stack was deleted manually (e.g. aws cloudformation delete-stack) without going through the platform"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Usage"
        },
        {
          "type": "code",
          "content": "# Audit your org in one region\npipeline-manager audit stacks --region us-east-1\n\n# JSON output (suitable for piping into jq / cron alerting)\npipeline-manager audit stacks --region us-east-1 --json\n\n# Another org's registry — only for a credential the platform lets list it (a system admin)\npipeline-manager audit stacks --org <orgId> --region us-east-1 --json\n\n# With a specific AWS profile\npipeline-manager audit stacks --profile production --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Flags:"
        },
        {
          "type": "table",
          "headers": [
            "Flag",
            "Purpose"
          ],
          "rows": [
            [
              "--region <region>",
              "AWS region to scan. Defaults to AWS_REGION, then AWS_DEFAULT_REGION, then CDK_DEFAULT_REGION, then us-east-1."
            ],
            [
              "--org <orgId>",
              "Audit this org instead of your own: sent as ?orgId= on GET /api/pipelines/registry (403 unless you are a system admin) and used to filter the stacks' OrgId tag. If the platform answers for a different org, the command fails (exit 2) rather than report that org's stacks as orphaned."
            ],
            [
              "--max-pages <n>",
              "Safety cap on CloudFormation DescribeStacks pages (~100 stacks each; default 200). Hitting it marks the scan truncated and exits 1."
            ],
            [
              "--profile <profile>",
              "AWS CLI profile (default: the standard AWS credential chain)."
            ],
            [
              "--json",
              "Emit a single JSON document instead of human output."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Exit codes"
        },
        {
          "type": "text",
          "content": "The command is designed to be cron-friendly:"
        },
        {
          "type": "table",
          "headers": [
            "Exit code",
            "Meaning"
          ],
          "rows": [
            [
              "0",
              "No drift"
            ],
            [
              "1",
              "One or more findings (orphaned and/or missing stacks), or an incomplete (truncated) scan"
            ],
            [
              "2",
              "AWS or platform error, or a scan failure"
            ]
          ]
        },
        {
          "type": "text",
          "content": "A typical alerting setup runs the audit nightly and pages on non-zero exit:"
        },
        {
          "type": "code",
          "content": "# /etc/cron.d/pipeline-builder-audit\n0 6 * * * deploy-bot pipeline-manager audit stacks --region us-east-1 --json > /var/log/pb-audit.json || alert-on-call \"pipeline-builder drift detected\"",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Remediation"
        },
        {
          "type": "text",
          "content": "Drift is not auto-fixed — the command reports, and prints with each finding the command that reconciles it (fix in the JSON):"
        },
        {
          "type": "list",
          "items": [
            "Orphaned stack: if the stack is still wanted, pipeline-manager pipeline register --id <pb.pipeline-id tag> --region <region> adds its registry row back. If it is a leftover (the pipeline definition really was deleted), aws cloudformation delete-stack --stack-name <name> --region <region>.",
            "Missing stack: pipeline-manager pipeline deregister --id <registryId> --yes removes the stale row (DELETE /api/pipelines/registry/:id; the registryId is in the finding). To recreate the stack instead, redeploy it (pipeline-manager pipeline deploy --id <pipelineId>), which refreshes the row."
          ]
        },
        {
          "type": "text",
          "content": "What it doesn't catch"
        },
        {
          "type": "list",
          "items": [
            "Out-of-region drift — only scans the region you pass with --region, and compares only that region's registry rows (rows of other regions are counted in registryEntriesOtherRegions, rows with no region in registryEntriesWithoutRegion). Run once per region you deploy to.",
            "Stack content drift — doesn't detect when a stack's resources have been edited in-console but the template still matches the last deploy. Use aws cloudformation detect-stack-drift for that.",
            "Mid-deploy states — only *_COMPLETE statuses are considered active. A stack stuck in CREATE_IN_PROGRESS or ROLLBACK_FAILED will look like a missing stack."
          ]
        }
      ],
      "anchor": "post-deploy-steps",
      "subAnchors": [
        "1-initialize-the-platform",
        "environment-variables",
        "build-the-managed-toolchain-release",
        "2-store-service-credentials",
        "3-set-up-the-account-connector-reporting",
        "what-is-and-isn-t-forwarded-to-the-platform",
        "4-verify-reporting",
        "how-reporting-works",
        "drift-detection-audit-stacks",
        "usage",
        "exit-codes",
        "remediation",
        "what-it-doesn-t-catch"
      ]
    },
    {
      "id": "cross-account-connector",
      "title": "Cross-account connector",
      "blocks": [
        {
          "type": "text",
          "content": "An account connector (infra setup-account) is one CloudFormation stack per AWS account and organization holding the request handler the platform runs and deploys through, EventBridge reporting and the key renewal; infra remove-account revokes it and deletes its stacks. Connectors are the only way the platform starts and stops pipelines. The platform never has pipelines in its own AWS account and holds no CodePipeline permission on any deploy target: every Run, Stop and plugin-upgrade redeploy becomes a queued run request that the platform signs and pushes to the connector installed in the pipeline's account, whose small Lambda acts with its own IAM role. Until an org installs a connector, Run answers NO_RUNNER and the pipeline page links to the Account connectors page (/dashboard/runners), whose Install a connector shows the install command; onboarding puts Install a connector before Run your first pipeline."
        },
        {
          "type": "note",
          "content": "Connector or runner? They are the same thing. The app, help and CLI messages say connector; the names AWS and the API use say runner, and stay that way so installed connectors keep working: the CloudFormation stack pipeline-builder-runner-<connectorId>, its RunnerRole and RunnerFunction, the /pipelines/runners routes, RUNNER_* error codes, pipeline.runner.* audit actions, the RUNNER_ID environment variable and the pipeline-manager runner … commands. In the AWS console every connector resource is described as a Pipeline Builder account connector and tagged pipeline-builder:component=account-connector."
        },
        {
          "type": "code",
          "content": "# In the pipelines' account, with that account's credentials:\npipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --dry-run   # the plan + exact IAM, no calls\npipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "Connectors are on for every org: there is no feature flag and nothing for the operator to provision. Each top-level org signs with its own Ed25519 key, created on the platform with its first connector; teams inherit their parent's key unless they switch to their own. Each connector verifies requests against its own key set at <platform>/api/pipelines/runner/runners/<runnerId>/jwks.json. Org admins rotate the key from the Signing key card (Connector settings on the Account connectors page) or pipeline-manager runner signing-key (the new key is published at once, signs 10 minutes later, and the old one is retired an hour after that). In an emergency an operator revokes one org's key from the system org, or turns on Pause all pipeline runs, which stops every run on the deployment. The key lifecycle, with a diagram, is in secret rotation: signing flow at a glance."
        },
        {
          "type": "text",
          "content": "One connector per AWS account per organization"
        },
        {
          "type": "list",
          "items": [
            "The rule. Each org has at most one connector in a given AWS account. One covers every region in its --regions, so an org never needs a second: re-run setup-account with the same --region to update it (it is found whatever its name; --account <id or name> names it explicitly). There are no connector groups and no failover.",
            "Identity. The connector id is the connector's platform id: every signed request's aud, the suffix of every resource name; it never changes. Its name is free text (1-64 characters, unique per org ignoring case): --name sets it, admins rename it on the Account connectors page (audited old → new), and requests carry it as an informational claim. Every reply echoes the connector id, the request id, the AWS account, the home region and (for an action naming a region) that region; the platform refuses a reply whose id or request id or region does not match, and pins the connector to the AWS account and home region of its first reply. A reply from another account or home region marks it unhealthy and nothing is delivered until an admin confirms the change (Confirm new account on the Account connectors page, POST /api/pipelines/runners/:id/confirm-account, audited); a later pong does not clear it. The signed ping that checks an endpoint not stored yet (a new connector, or a changed URL) is refused RUNNER_ACCOUNT_CHANGED when it answers from another account or home region, without flagging the stored connector, whose own endpoint keeps working.",
            "The template exceeds CloudFormation's 51,200-byte inline limit, so setup-account uploads it to the home region's CDK bootstrap bucket (--bootstrap creates one). A stack policy, set before every update, refuses replacing the connector endpoint, the deploy grant key or the reporting queues, and deleting a part that stays enabled; with --self-upgrade it is locked again after the update (Self-upgrade). --permissions-boundary <arn> applies one IAM permissions boundary to every role in the connector's stacks.",
            "How it is enforced. setup-account runs with your AWS credentials, lists the connector stacks in the account and reads each one's RUNNER_ID. A connector of your own org there makes it refuse and point you at updating it. The platform learns the AWS account id and home region only from the connector's own replies, and pins to them (see Identity).",
            "Different orgs may share an account. Each installs its own connector (stacks are named pipeline-builder-runner-<runnerId>, so they never collide), and setup-account warns that the account is shared. Connectors are never shared across unrelated orgs, and each connector trusts only its owning org's keys.",
            "A shared account is a shared trust boundary. Anyone with AWS access there can reach both orgs' pipelines directly, and each connector's IAM role can act on any pipeline matching its prefixes. Give each org distinct pipeline-name prefixes (--allowed-prefixes, the connector's ALLOWED_PIPELINE_PREFIXES). The pb.pipeline-id tag check still applies to every request, and discovery only probes the requesting org's connectors, so one org never sees another's AMBIGUOUS_RUNNER.",
            "Teams. A team uses its parent's connector when the parent shares it (shareWithTeams, on by default), signed with the parent's key. If the team installs its own connector in the same account, setup-account warns and asks first (--yes in scripts), and from then on the team's own connector wins: discovery takes the nearest level with a match (own, then parent, …), and two matches at the same level give AMBIGUOUS_RUNNER. Eligibility is checked again just before each delivery: a queued run whose parent connector was un-shared, or whose team moved under another parent, fails with RUNNER_NOT_ELIGIBLE instead of being sent, and the pipeline's link to that connector is cleared so the next run finds a connector again.",
            "Health. With no failover, a broken connector stops every pipeline in its account, so the platform sends a signed ping to every active connector each minute (RUNNER_HEALTH_PING_INTERVAL_SECONDS). Two failed pings in a row (RUNNER_UNHEALTHY_AFTER_PINGS), or one SIGNATURE_INVALID / RUNNER_REFUSED reply, mark it unhealthy: the owning org's admins (and admins of teams it is shared with) get a notice, the Account connectors page and each affected pipeline page show a banner, and RunnerUnreachable fires. Queued runs resume when it answers again: the first successful reply recovers it (decided by the stored health, so two replies arriving together recover it, audit it and notify the orgs once), except a connector flagged for an account change, which stays unhealthy until an admin confirms the account."
          ]
        },
        {
          "type": "text",
          "content": "Linking pipelines to connectors"
        },
        {
          "type": "text",
          "content": "The connector for a pipeline is found by its pb.pipeline-id tag, which only the connector can see, or (for a pipeline deployed through a connector) written once that connector's own deploy job has deployed it, which is its proof. Nobody re-points a connector by hand. When a pipeline is registered the platform probes the org's connectors in the background and saves the link; the pipeline page shows it under Runs via (Linked, Not linked yet, Not found, or Two connectors matched) with Find connector again to re-probe (step-up). An unlinked pipeline is discovered on its first Run, and a stale link is rediscovered once."
        },
        {
          "type": "text",
          "content": "The Account connectors page"
        },
        {
          "type": "text",
          "content": "Account connectors (/dashboard/runners, the Account connectors entry under Organization in the sidebar) is the only place a connector is viewed and managed. Reading it needs org_settings:write; every change on it asks for a step-up and needs an MFA-grade session (aal2), and a read-only session sees everything but can change nothing. Settings → Organization → Pipelines shows only a one-line summary (N connectors · default X · Manage connectors →) above the toolchain and plugin-security cards, and the old /dashboard/settings…#pipeline-runners link redirects to /dashboard/runners."
        },
        {
          "type": "list",
          "items": [
            "Summary tiles. Connectors, Needs attention, Update available and Upgrading. Your own and shared connectors are counted alike; Upgrading counts only your organization's own.",
            "Not answering. When one or more connectors are not answering, a banner across the top of the page says so.",
            "Filters. All, Needs attention, Update available and, when a parent organization shares connectors with yours, Shared with this team. Show revoked (off by default) lists revoked connectors too, greyed.",
            "Status. One table, one row per connector, each with one ranked Status, worst first: Account changed, Unreachable, Reporting failing · N (N failed reporting events waiting), Deploys off (deploys can be switched on in AWS), Setup not finished, Healthy. A revoked connector reads Revoked. The table sorts problems first by default, and the Status column is sortable.",
            "A row, expanded. The connector id (copyable), its AWS account and home region, its version, regions and last delivery, its EventBridge reporting line (\"Reporting: last event N min ago · M failed\"), Used by N pipelines (opens the list), its JWKS URL, and its Function URL hidden behind Show (keep it private). Its actions: Test (the result shows inline), Make default / Clear default (The default connector), Rename, Revoke, and the Share with teams and Teams may deploy through it toggles. When they apply, the row also shows the account-changed callout with Confirm new account …, the not-answering callout, Enable deploys in AWS (Turning deploys on), and the upgrade's details and progress (Self-upgrade).",
            "Shared connectors. A connector a parent organization shares with your team is listed as \"Managed by <parent>\" and \"Uses <parent>'s signing key\". Its only actions are Make default (when the parent lets teams deploy through it) and Clear default (when it is your team's explicit default); everything else is its owner's.",
            "Connector settings opens a section on the page with the organization's Signing key card: generate, rotate, cancel, finish, revoke in the danger zone (with a typed confirmation), and the key mode for teams (own or inherited). See secret rotation.",
            "Install a connector opens the install instructions on the page: the region, an optional name, the pipeline-manager infra setup-account command to run, and the platform's egress addresses for the API Gateway variant (Endpoint protection). With no connector yet, the empty page offers it directly.",
            "During an upgrade. While a connector's upgrade is in flight, its Rename, Revoke, Test, Confirm new account and sharing toggles are locked, with the reason shown.",
            "Links to a connector. /dashboard/runners?connector=<id> opens that connector's row and scrolls to it. A pipeline page's connector errors and the deploy panel link to the connector they are about."
          ]
        },
        {
          "type": "text",
          "content": "A run request, end to end"
        },
        {
          "type": "code",
          "content": "sequenceDiagram\n    autonumber\n    actor U as User\n    participant P as Pipeline service\n    participant Q as runner-dispatch queue\n    participant R as Runner Lambda\n    participant CP as CodePipeline\n    U->>P: POST /api/pipelines/:id/executions\n    P->>P: pick the runner: the saved link, else probe the org's runners\n    P->>Q: record the run request (queued, expires in 10 min)\n    P-->>U: 202 with the requestId\n    Q->>P: dispatch job\n    P->>P: not paused, runner healthy and still eligible\n    P->>P: sign a pb-run+jwt with the runner owner's key\n    P->>R: POST the compact JWS\n    R->>P: GET /api/pipelines/runner/runners/:runnerId/jwks.json (cache cold or kid unknown)\n    R->>R: verify signature, iss, aud and exp, then the jti replay check\n    R->>R: find the pipeline by its pb.pipeline-id tag, check the allowlist\n    R->>CP: StartPipelineExecution (clientRequestToken = requestId)\n    R-->>P: 200 outcome started, executionId\n    P->>P: run request becomes started\n    U->>P: GET /api/pipelines/:id/run-requests/:requestId",
          "language": "mermaid"
        },
        {
          "type": "text",
          "content": "A failed delivery (timeout, refused connection, 5xx, 429) is retried with backoff (1, 2, 4, … seconds, capped at 30) until the request expires. A connector's refusal (SIGNATURE_INVALID, RUNNER_REFUSED, …) fails the request at once, except NOT_YET_VISIBLE and DUPLICATE, which are retried, and PIPELINE_NOT_FOUND from a linked connector, which clears the link and rediscovers once. Stop and the plugin-upgrade redeploy follow the same path. Without Redis the queue runs in-process, which is correct only on one replica. How the signing key is chosen, rotated and revoked is in secret rotation."
        },
        {
          "type": "text",
          "content": "Trust model"
        },
        {
          "type": "table",
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "AWS access the platform holds for your account",
              "None. No role, no credentials, no STS grant. The platform needs no new IAM permissions on any deploy target."
            ],
            [
              "Your AWS account number",
              "Sent by the connector itself, to identify itself. Every reply carries the connector's AWS account id and home region, which the platform pins (a change blocks the connector until an admin confirms) and shows next to its name. Source-connection ARNs, which contain it, are returned for the picker. Pipeline ARNs are never returned."
            ],
            [
              "What the platform stores",
              "The connector's endpoint URL (treated as a secret: shown only to your org's admins, never logged), its name, pinned AWS account id and home region, bundle version, regions, health and reporting health."
            ],
            [
              "What the connector holds",
              "No platform credential. Nothing to store, rotate or leak. It trusts a request only because the platform's signature verifies."
            ],
            [
              "What a request can make the connector do",
              "Start, stop, read an execution's status, or look up a pipeline inside the allowlist you set at install; list the account's source connections and check one; read a GitHub repository with the stored token (GitHub API only); start, poll and stop a short inspect CodeBuild build that clones a repository through a connection. With deploys enabled (--deploy), also start, poll and stop a deploy build, and delete a purged pipeline's own stack (see Deploying a pipeline through a connector). With self-upgrade enabled (--self-upgrade), also start and read a build of the stack's upgrade project for a version number, which installs only a signed, provenance-attested release (see Self-upgrade). The platform cannot widen it."
            ],
            [
              "What the connector sends back",
              "An outcome (started, stopped, status, match, no_match, pong, and the source and inspection outcomes), an execution id and status, the source-connection list or check, the bounded repository reads or inspection snapshot Generate from Git asked for, or an error code — always with its identity echo (connector id, request id, AWS account, home region, and the action's region) and runnerVersion. Never a token, a pipeline ARN or anything else from your account."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Every request is checked, in this order (steps 1 and 2 before any AWS call):"
        },
        {
          "type": "list",
          "items": [
            "It is a compact JWS (alg: EdDSA, typ: pb-run+jwt) whose signature verifies against this connector's own key set at <platform>/api/pipelines/runner/runners/<RUNNER_ID>/jwks.json, which publishes only the keys the connector's owning org signs with: its own, or the parent's it inherits (fetched from that URL only, redirects refused; cached 10 minutes; an unknown key id, or a refresh that failed while keys are cached, refetches at most once a minute; a 404, for an unknown or revoked connector, means no keys and every request is refused). The issuer is pipeline-builder, the audience is this connector's id (the stack's RunnerId parameter is required: setup-account registers the connector first and deploys with its id, and a function without one refuses everything), and it was issued within its 10-minute lifetime (2 minutes of clock skew allowed). Otherwise: 401 SIGNATURE_INVALID.",
            "Its request id was not seen in the last 15 minutes. A repeat gets the earlier result back, or 409 DUPLICATE while the first is still running. This cache lives in one warm Lambda container (there can be two, and containers are recycled), so it is best effort. What actually keeps an at-least-once delivery from acting twice is CodePipeline: the request id is the start's clientRequestToken (the same request starts one execution), and a stop of an execution already stopping or stopped answers stopped.",
            "The pipeline is found by its identity tag (next section), and it is inside the allowlist. Otherwise: 403 RUNNER_REFUSED."
          ]
        },
        {
          "type": "text",
          "content": "If the platform itself were compromised, an attacker could send signed start/stop requests, and nothing more: only for pipelines carrying a platform pipeline id, and only inside your allowlist. You can delete the stack (or disable its Function URL) at any time."
        },
        {
          "type": "text",
          "content": "Threats and mitigations"
        },
        {
          "type": "table",
          "headers": [
            "Threat",
            "What stops it"
          ],
          "rows": [
            [
              "A stranger finds the connector's URL",
              "Every unsigned or wrongly signed request gets 401 before any AWS call; reserved concurrency 2 caps the cost. --api-gateway --allow-ip also blocks them at the network, and rate-limits each source IP with an AWS WAF rule (--waf-rate-limit)."
            ],
            [
              "A captured request is replayed",
              "exp is at most 10 minutes after iat; the request id is remembered for 15 minutes; CodePipeline's clientRequestToken makes a repeated start start nothing new."
            ],
            [
              "A request meant for one connector is sent to another",
              "The audience is the connector's own id (RunnerId), so any other connector refuses it with 401."
            ],
            [
              "The platform is made to call an internal or attacker host (SSRF)",
              "A stored endpoint must match .lambda-url.<region>.on.aws or .execute-api.<region>.amazonaws.com(.cn); delivery pins the resolved public IP and refuses redirects."
            ],
            [
              "Another org, or a team, drives your connector",
              "Connector rows are row-level-secured to the owning org; only connectors the owner shares with its teams (shareWithTeams) are probed for them; registering, editing and revoking need org_settings:write, step-up and an MFA-grade session."
            ],
            [
              "A signed request names a pipeline outside the allowlist",
              "The IAM role covers only the allowlisted regions and prefixes, and the handler checks the allowlist before acting: 403 RUNNER_REFUSED."
            ],
            [
              "A pipeline is renamed, moved or duplicated to impersonate another",
              "The connector acts only on the pipeline whose pb.pipeline-id tag matches; duplicates give 409 AMBIGUOUS_PIPELINE, a mismatched hint 409 PIPELINE_IDENTITY_MISMATCH."
            ],
            [
              "An org's connector signing key leaks",
              "It signs for that org's connectors only. The org's admins rotate it (the new key is published at once and signs 10 minutes later; the old one is retired an hour after that) or revoke it at once from the Signing key card (Connector settings on the Account connectors page); an operator can revoke any org's key from the system org. The private key never leaves the platform and is stored encrypted per org (see secret rotation)."
            ],
            [
              "Org B's connector is sent a request signed by org A",
              "The platform signs with the key of the org that owns the connector row (or the key it inherits), never one named in a request, and each connector's JWKS carries only that key's states, so the signature fails with 401."
            ],
            [
              "The JWKS endpoint is spoofed",
              "The connector fetches keys only from the platform URL fixed at install (PLATFORM_BASE_URL, which must be HTTPS in production), with redirects refused."
            ],
            [
              "Account details leak from the platform",
              "The platform stores no credentials and no pipeline ARNs; it keeps each connector's AWS account id and home region (for pinning) and shows them to the org's admins. The endpoint URL is shown only to the owning org's admins and is never logged or audited."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Finding the pipeline (tag lookup)"
        },
        {
          "type": "text",
          "content": "Every pipeline the platform deploys carries the tag pb.pipeline-id = <platform pipeline id>, and user tags cannot overwrite it. The connector finds the pipeline by that tag, never by name: tag:GetResources filtered to codepipeline:pipeline, in each allowlisted region (the request's region hint first), following every page."
        },
        {
          "type": "table",
          "headers": [
            "Tag lookup finds",
            "The connector"
          ],
          "rows": [
            [
              "Exactly one pipeline",
              "Takes its name and region from the result, checks the allowlist, acts."
            ],
            [
              "More than one",
              "Refuses: 409 AMBIGUOUS_PIPELINE. Two deployments in this account carry the same platform id; remove the duplicate."
            ],
            [
              "None",
              "Checks the hint (the name and region the platform last recorded) with ListTagsForResource, and acts only if that pipeline's tag matches. A pipeline with no tag gives 409 PIPELINE_NOT_TAGGED (redeploy it with pipeline-manager pipeline deploy); another pipeline's tag gives 409 PIPELINE_IDENTITY_MISMATCH; no pipeline there gives 404 PIPELINE_NOT_FOUND (the platform then clears a stale link and looks for the pipeline across your connectors once). With no hint to check, 409 NOT_YET_VISIBLE."
            ]
          ]
        },
        {
          "type": "text",
          "content": "The tagging index can trail a fresh deploy by a few minutes; the hint covers that. NOT_YET_VISIBLE (only when there is no hint) makes the platform redeliver every 15 seconds for up to a minute before failing the request. A pipeline the index still lists after deletion answers 404 PIPELINE_NOT_FOUND when started."
        },
        {
          "type": "text",
          "content": "tag:GetResources cannot be limited to particular resources (an AWS restriction), so the connector can read tags across the account. The call is read-only and its results never leave the account. Every action the connector can take is still limited to the allowlisted pipelines."
        },
        {
          "type": "text",
          "content": "The stack"
        },
        {
          "type": "text",
          "content": "pipeline-builder-runner-<runnerId>. The connector's name lives on the platform, not in the stack: free text, 1-64 characters, unique among an organization's non-revoked connectors ignoring case (409 RUNNER_LABEL_TAKEN) — the same rule for --name, the API and the dashboard's Rename — so setup-account --account <id or name> always finds exactly one connector. An account holds at most one connector per org; other orgs' connectors may sit beside it:"
        },
        {
          "type": "table",
          "headers": [
            "Part",
            ""
          ],
          "rows": [
            [
              "Lambda",
              "Node.js 26, 30 s timeout, reserved concurrency 2, which caps the cost of anyone hammering the endpoint. It runs the bundle shipped with your pipeline-manager version and reports that version in every response (shown on the Account connectors page); re-running setup-account with a newer CLI installs that CLI's bundle, and a connector set up with --self-upgrade can also be upgraded from the dashboard (Self-upgrade). setup-account prints the bundle's SHA-256 (in --json too), so you can check it against the release notes"
            ],
            [
              "Execution role",
              "tag:GetResources; codepipeline:StartPipelineExecution, StopPipelineExecution, GetPipelineExecution, ListTagsForResource (exactly the calls the handler makes) on arn:<partition>:codepipeline:<region>:<account>:<prefix>, one ARN per allowlisted region and prefix. For the Source connection picker: codeconnections: / codestar-connections: ListConnections and ListHosts (AWS allows no resource scoping for a List), GetConnection and GetHost on the account's connections and hosts in the allowlisted regions, and secretsmanager:DescribeSecret on the GitHub token secrets only — pipeline-builder//github-token (bare, and with AWS's 6-character suffix -??????) and pipeline-builder//github-token/. For Generate from Git on a private repository: secretsmanager:GetSecretValue on those same secrets only — the connector reads the token, sends it only to api.github.com and never returns or logs it. For Generate from Git through a CodeConnections connection: codebuild:StartBuild / BatchGetBuilds / StopBuild on the stack's own inspect project only, codeconnections:PassConnection / codestar-connections:PassConnection on the account's connections in the stack's region — only to codebuild.amazonaws.com — and s3:GetObject on the inspect results bucket's objects (no delete: the bucket's one-day lifecycle removes them). With reporting on, sqs:GetQueueAttributes on the reporting dead-letter queue and ssm:GetParameter on the events Lambda's last-event parameter, for the reporting health its pong carries. The inspect project's own role may use (UseConnection, GetConnectionToken, GetConnection) the account's connections in that region, write the results bucket and its log group, nothing else; the bucket is SSE-S3 encrypted, blocks public access, refuses non-TLS requests, lets only that role write and only the connector read, denies everyone else reads and deletes, and expires objects after a day. With deploys on, the deploy project's CodeBuild calls. CloudWatch Logs. Nothing else."
            ],
            [
              "Allowlist",
              "--regions (default: the stack region) and --allowed-prefixes (default: your org's identity plus -, derived from its registered pipelines' default names: <root-slug>- for a top-level org, which admits every one of its teams' pipelines too; <root-slug>-<team-slug>- for a team's own connector, which admits only that team's. Slugs hold no hyphens, so a default prefix never matches another org's or team's pipelines). --allowed-prefixes '*' covers every pipeline in those regions and needs --yes."
            ],
            [
              "Logs",
              "Each request is logged in the connector's own CloudWatch log group (90-day retention) with the request id and the requesting platform user id, never an ARN, account id or signature. Actions show in CloudTrail as the connector's role."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Endpoint protection: Function URL or API Gateway"
        },
        {
          "type": "text",
          "content": "By default the connector is reached through a Lambda Function URL with AuthType NONE. That is deliberate. The platform has no AWS identity to sign SigV4 with, so the gate is the request signature, verified before any AWS call, plus the reserved concurrency cap. A stranger who learns the URL can make it answer 401, and nothing else."
        },
        {
          "type": "text",
          "content": "To also restrict who can reach it, front it with API Gateway instead:"
        },
        {
          "type": "code",
          "content": "pipeline-manager infra setup-account --region us-east-1 --api-gateway --allow-ip 203.0.113.10/32 --allow-ip 203.0.113.11/32",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "This deploys a regional REST API whose resource policy admits only the given CIDRs (your platform's egress IPs; when the operator has configured them, the Account connectors page lists them under Install a connector), throttled to 5 requests per second, and no Function URL. The signature checks still apply. A resource-policy change takes effect only when the API is redeployed, so setup-account names the API deployment after the allowlist: re-running it with different --allow-ip values deploys the new policy."
        },
        {
          "type": "text",
          "content": "The API stage also gets an AWS WAF rate limit: a regional WAFv2 web ACL with one rate-based rule that blocks any source IP sending more than --waf-rate-limit requests (default 1000) in a 5-minute window, associated with the runner stage. It sits in front of the resource policy and the stage throttle, so a flood is dropped by WAF before it reaches API Gateway's own limits or the Lambda. The default leaves room for a busy org (the platform sends a few requests per run and a status read every 15 seconds per watched execution) while staying under the stage throttle of 1500 per 5 minutes; WAFv2 accepts 10 to 2,000,000,000. The rate limit is the stack parameter WafRateLimit, so re-running setup-account with a new value changes it in place."
        },
        {
          "type": "code",
          "content": "pipeline-manager infra setup-account --region us-east-1 --api-gateway --allow-ip 203.0.113.10/32 --waf-rate-limit 500\npipeline-manager infra setup-account --region us-east-1 --api-gateway --allow-ip 203.0.113.10/32 --no-waf   # no web ACL",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "A web ACL is billed by AWS (per web ACL, per rule and per million requests); --no-waf leaves it out, and the resource policy, the stage throttle and the signature checks still apply. --waf-rate-limit and --no-waf apply only with --api-gateway: the Function URL entry point has no WAF (AWS WAF cannot be attached to a Lambda Function URL), and it is unchanged. The dry run shows the rate limit under waf. With the WAF on, the credentials that run setup-account must also be allowed to manage AWS WAF web ACLs and their association with the API stage. The connector's own execution role is unchanged."
        },
        {
          "type": "text",
          "content": "How install works"
        },
        {
          "type": "list",
          "items": [
            "Check the platform (connectors must be available: not paused by the operator), the account (list its connector stacks, refuse a second connector of your org, warn about other orgs' connectors and about a parent's shared connector) and the org's signing key. A top-level org with no key gets one when the connector registers in step 2; --generate-key creates one first (step-up); a team that inherits from a parent with no key is refused (the parent's admins generate one, or the team switches to its own key); an unreadable key is refused. Nothing is created in AWS before this passes.",
            "Register a pending connector: POST /api/pipelines/runners { label, regions }, gated by step-up (--step-up auto|password|totp|browser, as store-token) and an MFA-grade session. The platform returns the connector's id.",
            "Deploy the stack once, with that id as RUNNER_ID, and upload the bundled handler. From its first invocation the connector accepts only requests addressed to itself.",
            "Read the endpoint from the stack outputs. It is never printed.",
            "Send it: PATCH /api/pipelines/runners/:id { functionUrl } (step-up). setup-account prints the connector's own JWKS URL. The platform checks the host and sends a signed ping; a pong makes the connector active. If the ping fails (422 RUNNER_PING_FAILED), the stack stays deployed and the connector stays pending. Check the connector's CloudWatch logs and re-run setup-account, which resumes with the same connector. The platform deletes connectors still pending after 24 hours.",
            "Check event reporting: reporting is part of the same connector unless you pass --no-reporting (then runs the connector starts show as started but report no progress, and setup-account warns). Reporting needs the reporting:ingest key from infra store-token --scope reporting:ingest; setup-account refuses reporting without it and names that command."
          ]
        },
        {
          "type": "text",
          "content": "Re-running setup-account on an installed stack updates it in place: same connector, the new allowlist and code. A still-pending connector, or one whose endpoint changed (for example after switching to --api-gateway), gets the endpoint sent again; an active one gets a signed test ping."
        },
        {
          "type": "text",
          "content": "Without the platform: pipeline run / pipeline stop"
        },
        {
          "type": "text",
          "content": "The dashboard can't run a pipeline without a connector, but anyone with AWS credentials for the account can start and stop it from a terminal:"
        },
        {
          "type": "code",
          "content": "pipeline-manager pipeline run  --id <pipelineId> --profile customer-account\npipeline-manager pipeline stop --id <pipelineId> --execution <executionId> --profile customer-account",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The CLI asks the platform only where the pipeline is, then performs the same identity check: the CodePipeline's pb.pipeline-id tag must equal --id."
        },
        {
          "type": "text",
          "content": "Teardown"
        },
        {
          "type": "code",
          "content": "pipeline-manager infra remove-account --region us-east-1",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "This revokes the connector on the platform first (step-up): delivery stops, its pipeline links are cleared and pending requests expire. Then it revokes the stored reporting key, deletes the regional forwarders and the home stack, and lists what it deliberately keeps (the KMS key's deletion window, log groups, the stored secrets). If the revoke fails for any reason other than \"already gone\", the stacks are left in place, so a connector the platform still believes in never silently disappears. The connector revoked is the one the stack in this account and region names (--account <id or name> picks it explicitly). With no stack there, only a still-pending connector of that name is revoked; an active one is refused (it is installed in another account or region, so re-run there or revoke it on the Account connectors page). Deleting the stack by hand (or disabling the Function URL) also cuts the platform off at once; the connector's Status then reads Unreachable and it can be revoked on the Account connectors page."
        },
        {
          "type": "text",
          "content": "Connector metrics and alerts"
        },
        {
          "type": "text",
          "content": "The pipeline service exports these connector series, with no connector, org or URL in any label:"
        },
        {
          "type": "table",
          "headers": [
            "Metric",
            "Labels"
          ],
          "rows": [
            [
              "pipeline_runner_delivery_total",
              "outcome (the connector's outcome, refused, retry or not_yet_visible) and code: a connector error code from the shared catalog (SIGNATURE_INVALID, RUNNER_REFUSED, …), a delivery failure class (timeout, http_5xx, dns_nxdomain, …), or none for a success"
            ],
            [
              "pipeline_runner_requests_total",
              "status: queued, then the terminal started, stopped, failed or expired"
            ],
            [
              "pipeline_runner_scope_changes_total",
              "field: pipelinePrefixes, regions or capabilities — a pong reported another scope than stored (a re-run setup-account); each is audited pipeline.runner.scope_change"
            ],
            [
              "pipeline_runners_unhealthy",
              "(gauge) active connectors marked unreachable, exported only by the pipeline replica that currently holds the sweep lock (a replica whose sweep is skipped drops its copy)"
            ],
            [
              "pipeline_runner_signing_keys",
              "(gauge) state: next, active, retiring, retired"
            ],
            [
              "pipeline_runner_signing_key_age_days",
              "(gauge) age of the oldest active key"
            ],
            [
              "pipeline_runner_signing_keys_over_age",
              "(gauge) active keys older than RUNNER_KEY_MAX_AGE_DAYS"
            ],
            [
              "pipeline_runner_signing_keys_unreadable",
              "(gauge) orgs whose effective key failed to decrypt at the last attempt"
            ],
            [
              "pipeline_runner_signing_key_invalidations_total",
              "source: pubsub or poll"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The refusal codes the alerts watch, and status=\"expired\", are created at zero when dispatch starts, so the first one after a restart is seen. Every target ships five alerts on them:"
        },
        {
          "type": "table",
          "headers": [
            "Alert",
            "Fires when",
            "Severity"
          ],
          "rows": [
            [
              "RunnerUnreachable",
              "any connector is unhealthy (no hold: the gauge is already debounced by the pings)",
              "warning"
            ],
            [
              "RunnerSignatureInvalid",
              "any SIGNATURE_INVALID in 10 minutes: an org's key state, the connector's JWKS reachability, or a connector's clock",
              "critical"
            ],
            [
              "RunnerSigningKeyUnreadable",
              "any org's signing key can't be decrypted; that org's runs fail with RUNNER_KEY_UNREADABLE",
              "critical"
            ],
            [
              "RunnerRefusalSpike",
              "more than 5 RUNNER_REFUSED, PIPELINE_IDENTITY_MISMATCH or AMBIGUOUS_PIPELINE refusals of one code in 15 minutes, held 5 minutes",
              "warning"
            ],
            [
              "RunnerRequestsExpiring",
              "any run request expired undelivered in 30 minutes",
              "warning"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Deploying a pipeline through a connector"
        },
        {
          "type": "text",
          "content": "A pipeline created in the dashboard (Generate from Git, the wizard, a template) is only a config until it is deployed. With deploys enabled on a connector, the dashboard deploys it into that connector's AWS account without anyone handing the platform AWS credentials: the create flow's Next step: deploy it and a never-deployed pipeline's page show Deploy through an account connector. Exactly one connector able to deploy it is pre-selected (Deploy to label (region), then step-up); several give a dropdown (connectors that cannot deploy it are listed, disabled, with the reason: deploys not enabled, update required, not answering, prefix or region allowlist, a parent's connector whose owner has not let teams deploy through it, a connector being upgraded (runner_upgrading, see Self-upgrade), or — for a pipeline reading its source through a CodeConnections connection — a connector in another AWS account or region than that connection, see The default connector); none explains why and shows the setup command. Deploying needs a two-factor session (the deploys route requires assurance 2 and a step-up): on a single-factor session the panel says Deploying needs MFA, with a link to set it up, instead of offering Deploy or Retry, and a deploy Create and deploy hands the panel to start waits until the session's assurance is known, then is not started on a single-factor session. pipeline-manager pipeline deploy --id <id> with your own credentials stays the alternative."
        },
        {
          "type": "text",
          "content": "A deploy is only for a pipeline with no registry row (ALREADY_DEPLOYED otherwise), and one pipeline has at most one active deploy. The connector's Lambda cannot run cdk, so it starts a CodeBuild project in the connector stack that runs the pipeline's own managed cdk-synth image pinned by digest; the build runs the hidden pipeline-manager pipeline deploy-job command."
        },
        {
          "type": "code",
          "content": "sequenceDiagram\n    autonumber\n    actor U as User\n    participant P as Pipeline service\n    participant R as Runner Lambda\n    participant K as KMS key (runner stack)\n    participant B as CodeBuild deploy job\n    participant A as Runner's AWS account\n\n    U->>P: Generate / create the pipeline\n    U->>P: POST /pipelines/:id/deploys {runnerId, region} (pipelines:write, step-up, MFA)\n    P->>P: never deployed, compliance re-run, toolchain speaks deploy protocol, rate limit + per-runner cap\n    P->>P: mint single-use grant (only its sha256 stored), queue the deploy request\n    P->>R: signed pb-run+jwt {action: deploy, deploy: {grant, region, names, image digest, protocol}}\n    R->>R: runner lists deploy:1, region + names inside the allowlist, not already deployed\n    R->>K: kms:Encrypt(grant, context {runnerId, purpose: deploy-grant, requestId})\n    R->>B: StartBuild (image @digest, env: request id, names, grant CIPHERTEXT only)\n    R-->>P: deploying {buildId}\n    B->>K: kms:Decrypt(grant) (only the DeployRole may)\n    B->>P: POST /runner/deploys/:requestId/session {grant}\n    P-->>B: session token (no-store, valid to the deadline); grant is spent\n    B->>P: GET pipeline, POST plugin-lookup (session only)\n    B->>A: prechecks: CDK bootstrap version, needed secrets, existing stack ownership\n    B->>A: clean a failed first deploy of THIS pipeline (ROLLBACK_COMPLETE), if any\n    B->>A: cdk synth + cdk deploy through the bootstrap roles\n    B->>P: POST registry (names forced from the session) → runner link set\n    B->>P: POST progress / result {code}\n    loop every RUNNER_DEPLOY_STATUS_POLL_SECONDS until terminal or deadline\n        P->>R: signed deploy_status {deployRequestId, buildId}\n        R-->>P: buildState, stage, result code (never logs or ARNs)\n    end\n    P->>P: deployed (session revoked)\n    U->>P: GET /pipelines/:id/deploys/:requestId (2 s → 10 s backoff)",
          "language": "mermaid"
        },
        {
          "type": "text",
          "content": "The page follows the deploy through its stages (queued, starting, authenticating, fetching, checking the account, removing a failed earlier attempt when needed, synthesizing, deploying, registering), offers Cancel (before delivery the request is cancelled outright; a running build gets a signed deploy_cancel → StopBuild), and resumes it on reload (GET /pipelines/:id/deploys/latest). A failure shows its code's copy and next steps, where its build log is (the CodeBuild project, log group /aws/codebuild/pipeline-builder-runner-deploy-<runnerId> and build id; open CloudWatch in the connector's account, the platform never reads it), and Retry / Change connector when the code is retryable. At RUNNER_DEPLOY_DEADLINE_MINUTES the platform first reads the build's status: a build that already finished keeps its real outcome, and one still running is cancelled and fails DEPLOY_TIMED_OUT. A cancelled or timed-out deploy's session is wiped, and the deploy job stops on the facade's next 401: before cdk deploy it never starts it, and during it a 30-second heartbeat aborts the cdk process (DEPLOY_CANCELLED). A CloudFormation update cdk already submitted still runs to completion. While a connector is deploying a pipeline, purging it is refused with 409 DEPLOY_IN_PROGRESS, even with ?force=true. Cancel the deploy first."
        },
        {
          "type": "text",
          "content": "Trust model"
        },
        {
          "type": "table",
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "What enabling deploys lets the platform do",
              "Ask the connector to run one build of a fixed project with a fixed buildspec, role and timeout (no override of either), on the pipeline's managed cdk-synth image pinned by digest from your stack's registry host. The request chooses only the region (inside the allowlist), the names (inside the prefix allowlist) and the digest."
            ],
            [
              "What the deploy itself can do",
              "Whatever the account's CDK bootstrap roles allow. The DeployRole can only assume cdk-<qualifier>-{deploy,file-publishing,image-publishing,lookup}-role-<account>-<region> for allowlisted regions, read the bootstrap version, describe pipeline-builder/* secrets and read the registry credential. It has no iam:* and no direct CloudFormation writes. The real limit is the bootstrap execution policy (pipeline-manager infra bootstrap --cloudformation-execution-policies), plus the optional PermissionsBoundaryArn (--permissions-boundary), applied to the DeployRole like every other role in the connector's stacks. Bootstrap with a policy scoped to what your pipelines need."
            ],
            [
              "What the build gets from the platform",
              "A single-use grant, KMS-wrapped in the account, exchanged once for a session that reaches only that deploy's facade (/api/pipelines/runner/deploys/:requestId/…: the pipeline, plugin lookup, progress, the registry write, the result). The session is revoked at any terminal status."
            ],
            [
              "What the platform learns",
              "The build id (<project>:<uuid>, no account id), its state, stage and a result code from a fixed list. Never a log line, a message or an ARN."
            ],
            [
              "Proof for the connector link",
              "The link to the connector is written only after that connector's own job deployed the pipeline."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Threats and mitigations"
        },
        {
          "type": "table",
          "headers": [
            "Threat",
            "Mitigation"
          ],
          "rows": [
            [
              "The grant leaks from the account (CodeBuild env overrides are visible to BatchGetBuilds and logged in CloudTrail's StartBuild)",
              "The job grant reaches CodeBuild only KMS-encrypted (PB_DEPLOY_GRANT_CIPHERTEXT); the job decrypts it, exchanges it once for a session and removes it from its environment before running cdk. The key (DeployGrantKey, in the connector stack) lets only the connector role encrypt and only the deploy role decrypt, both with the encryption context {runnerId, purpose: deploy-grant, requestId} (no other key allowed), so a ciphertext decrypts only for the deploy request it was wrapped for."
            ],
            [
              "A grant is replayed",
              "It is single-use and short-lived (the build queue timeout plus a margin): a second exchange is refused 401 DEPLOY_GRANT_INVALID, counted in pipeline_runner_deploy_grant_rejections_total{reason=\"reused\"}, audited pipeline.deploy.grant_reuse, and pages RunnerDeployGrantReuse (critical). An exchange after expiry is DEPLOY_GRANT_EXPIRED, a separate reason. See the runbook."
            ],
            [
              "A malicious or swapped image",
              "The project's image is ${RegistryPullHost}/system/cdk-synth@sha256:…: the host comes only from the stack, the repository is exactly system/cdk-synth, and the digest is the one the pipeline's pinned toolchain release recorded. The job refuses to run when its deploy-job protocol differs from the claim's (DEPLOY_JOB_PROTOCOL_MISMATCH)."
            ],
            [
              "A request outside the allowlist",
              "Region and names are checked against the connector's allowlist before StartBuild (403 RUNNER_REFUSED); the DeployRole can assume bootstrap roles only in allowlisted regions."
            ],
            [
              "A deploy overwrites a stack that is not this pipeline's",
              "Before deploying the job reads the target stack: tagged pb.pipeline-id for another pipeline, or untagged, is STACK_OWNED_BY_OTHER_PIPELINE. Only this pipeline's own failed first deploy (ROLLBACK_COMPLETE / DELETE_FAILED, never CREATE_COMPLETE) is deleted before retrying."
            ],
            [
              "An old connector bundle is sent a deploy",
              "The platform sends deploy actions only to a connector whose last pong listed deploy:1 (RUNNER_DEPLOY_UNSUPPORTED otherwise), so an old bundle never answers SIGNATURE_INVALID."
            ],
            [
              "A team deploys through its parent's connector",
              "Only when the parent turned on Teams may deploy through it (shareDeploysWithTeams, off by default) on a connector it shares."
            ]
          ]
        },
        {
          "type": "text",
          "content": "What --deploy adds to the stack"
        },
        {
          "type": "text",
          "content": "All of it under the EnableDeploy parameter (default false, condition UseDeploy):"
        },
        {
          "type": "table",
          "headers": [
            "Part",
            ""
          ],
          "rows": [
            [
              "DeployProject",
              "AWS::CodeBuild::Project pipeline-builder-runner-deploy-<runnerId>: no source or artifacts, an inline buildspec the connector cannot override, never privileged, QueuedTimeoutInMinutes 30, TimeoutInMinutes = --deploy-timeout (60, 10–120: at most the platform's deploy deadline RUNNER_DEPLOY_DEADLINE_MINUTES, default 120, which cancels a longer deploy), ConcurrentBuildLimit = --deploy-concurrency (2)."
            ],
            [
              "DeployRole",
              "pb-runner-deploy-<runnerId>. Trusted by CodeBuild for this account and project only (aws:SourceAccount, aws:SourceArn); sts:AssumeRole on the CDK bootstrap roles of each allowlisted region; ssm:GetParameter on /cdk-bootstrap/<qualifier>/version; secretsmanager:DescribeSecret on pipeline-builder/*; GetSecretValue on the registry credential only; its log group; kms:Decrypt on the grant key. Optional permissions boundary (--permissions-boundary)."
            ],
            [
              "DeployLogGroup",
              "/aws/codebuild/pipeline-builder-runner-deploy-<runnerId>, 90-day retention."
            ],
            [
              "DeployGrantKey",
              "AWS::KMS::Key, key rotation on: only the connector role may kms:Encrypt and only the deploy role may kms:Decrypt, each only with the encryption context {runnerId, purpose: deploy-grant, requestId} (requestId required, no other key allowed)."
            ],
            [
              "RunnerRole additions",
              "codebuild:StartBuild, BatchGetBuilds, StopBuild, ListBuildsForProject on the DeployProject ARN only."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Parameters: RegistryPullHost (--registry-pull-host), RegistryCredentialSecretName (pipeline-builder/<orgId>/registry-push), CdkQualifier (--cdk-qualifier, default hnb659fds), DeployTimeoutMinutes (--deploy-timeout), DeployConcurrency (--deploy-concurrency), and, for every role in the stack, PermissionsBoundaryArn (--permissions-boundary)."
        },
        {
          "type": "text",
          "content": "The connector's deploy build runs unprivileged (no Docker daemon). Pipelines built by Pipeline Builder never contain Docker image assets: every step image is pulled from the platform registry pinned by digest, and nothing is built at synth. The deploy job checks the synthesized assembly anyway; if a stack ever carried a Docker image asset it stops with DEPLOY_NEEDS_PRIVILEGED before deploying. Deploy such a pipeline with pipeline-manager pipeline deploy from a machine with Docker. There is no privileged-mode setting on the connector."
        },
        {
          "type": "text",
          "content": "Turning deploys on"
        },
        {
          "type": "list",
          "items": [
            "Store the registry pull credential the deploy project reads (required; setup-account --deploy refuses without it): pipeline-manager infra store-token --scope registry:push --region <stack-region>.",
            "Bootstrap CDK (version 21 or later) in every allowlisted region, with an execution policy scoped to what your pipelines deploy: pipeline-manager infra bootstrap --region <region> (add --qualifier <q> if not the default, and --cloudformation-execution-policies <policy-arns>), or pass --bootstrap to setup-account to bootstrap the missing regions for you. setup-account --deploy checks each region and warns; --require-bootstrap refuses instead. The deploy job never bootstraps; a missing or outdated bootstrap fails CDK_NOT_BOOTSTRAPPED / CDK_BOOTSTRAP_OUTDATED naming the command.",
            "Update the connector (same --region): pipeline-manager infra setup-account --region <region> --deploy [--require-bootstrap|--bootstrap] [--cdk-qualifier q] [--deploy-timeout 60] [--deploy-concurrency 2] [--permissions-boundary arn] [--registry-pull-host host[:port]]. Its next pong reports deploy:1, and the Account connectors page badges it Deploys enabled. Re-running setup-account without --deploy turns deploys off.",
            "Optional: let teams it is shared with deploy through it (Teams may deploy through it, step-up)."
          ]
        },
        {
          "type": "text",
          "content": "Without the CLI. A connector of your organization that does not report deploy:1 shows Enable deploys in AWS (in its row on the Account connectors page, in a pipeline's Deploy panel, and in the create form's Deploy with). It opens the CloudFormation console's Update stack page for pipeline-builder-runner-<runnerId> in the stack's region (read from the connector's endpoint) with EnableDeploy=true, RegistryPullHost (the platform URL's host) and RegistryCredentialSecretName passed as console parameters, and lists the same checks setup-account --deploy runs first: the registry pull credential in the stack region (step 1) and a CDK bootstrap of version 21+ in every allowlisted region (step 2), with their commands, and the parameter values to confirm. The update runs in your own AWS account with your console credentials (the platform holds no AWS access); the page re-reads the connector every 30 seconds for up to 30 minutes (then it stops and offers Check now, which reads again and waits another 30 minutes), and the connector reports deploy:1 on its next health ping (every minute). A connector a parent org shares with a team is turned on by the parent's admins."
        },
        {
          "type": "text",
          "content": "A pipeline outside a connector's prefix allowlist. A connector of your organization whose allowlist does not cover the pipeline's CodePipeline name (prefix_mismatch) shows a connector admin (org_settings:write) the exact command that widens it (other members see only the reason), with every value filled in: pipeline-manager infra setup-account --deploy --region <its home region> [--regions <its regions>] [--no-reporting] --account <its id> --allowed-prefixes <its current prefixes>,<the pipeline's prefix> — the pipeline's prefix is your organization identity plus - for a name derived from it (acme-), the name itself for any other (a custom name, including one that carries one of your teams' identities: the root's connector is not widened to the whole team); the list is deduplicated and never , and --no-reporting is added for a connector set up without reporting. setup-account re-states the connector from its flags, so before updating it lists any other setting of the stack the run would change (API Gateway, allowed IPs, WAF, reporting, DORA, permissions boundary, the deploy settings) — before → after, with the flag that keeps it — and asks to confirm (--yes applies them; a run that cannot ask stops). Add the flags it names to keep those settings. Run it with credentials for the connector's AWS account (the panel names the account). It is a CLI step, not a console link: setup-account also scopes the connector role's IAM grants and the reporting rules (every region's forwarder) to the prefixes and checks them against other organizations' connectors in the account, so editing the stack's AllowedPipelinePrefixes parameter alone would widen only the connector's own check. The other way is a pipeline name the allowlist already covers (a pipeline's organization is fixed; its name can be changed until it is deployed). A pipeline whose name carries another organization's identity is never offered a widening: that connector belongs to your organization and is not widened to another's pipeline names. A connector a parent org shares is widened only by its owner. A connector admin (org_settings:write) can press Check connector* again after the update (deploys off or a prefix mismatch): it sends the connector a signed test ping (step-up), which stores what it reports now, and re-reads the targets — instead of waiting for the next health ping."
        },
        {
          "type": "text",
          "content": "Create and deploy. The create form (dashboard Generate, Create pipeline on the Pipelines page, onboarding) resolves Deploy with for the draft before anything is created (GET /pipelines/deploy-targets?project=…, judged against the CodePipeline name the draft will get): one deploy-capable connector is shown read-only; several give a dropdown preselected in the connector-choice order; none says No connector can deploy yet with each connector's reason, Enable deploys in AWS and the setup command (the same explanation as a pipeline's Deploy panel). Deploying needs a two-factor session (the deploys route requires assurance 2 and a step-up): on a single-factor session Deploy with says Deploying needs MFA with a link to set it up, and Create and deploy (in the Create only ▾ menu) is disabled with that reason; the connector is still shown and can be picked, since it reads the repository and lists its source connections. A pasted connection ARN in another account or region than that connector deploys to also disables Create and deploy, saying which. Each create tab keeps its own Deploy with pick. Create and deploy creates the pipeline, asks once to confirm it's you (the deploy's step-up), starts the deploy, follows it in place, and the pipeline is registered when it finishes. A pipeline already registered, or with a deploy already running, is not deployed again (the running deploy is followed). A connector chosen there that can no longer deploy it by then is said (\"<connector> can no longer deploy it — choose another\") and the normal choice is shown. A failed deploy keeps the saved pipeline, with Retry and Change connector; one that failed on its source connection (or a missing GitHub token) links to Change the source connection, which opens the pipeline's editor on its source. The dialog can't be closed while the create is in flight, and closing it while the deploy starts or runs says the deploy continues, with a link to the pipeline. Create only saves it without deploying, and its next step starts on the connector and region Deploy with showed. Once deployed, the panel says how the pipeline runs (on every push to its branch for a source with trigger AUTO, only when started for NONE) and links to its Runs tab."
        },
        {
          "type": "text",
          "content": "Deploy notifications. When a deploy through a connector finishes, the person who started it gets an inbox notification (and its email / webhook channels): Pipeline \"<name>\" is deployed (the region, and that its runs show on the pipeline's Runs tab), or Deploying pipeline \"<name>\" failed with the failure's one-line title — the same title the Deploy panel shows, from the api-core deploy catalog (RUNNER_DEPLOY_ERRORS[code].title, else the failure class's label). A system-requested deploy notifies nobody; the notice never names an account id, a grant or a build log."
        },
        {
          "type": "text",
          "content": "Deploys are limited to DEPLOY_REQUESTS_PER_HOUR per org and MAX_ACTIVE_DEPLOYS_PER_RUNNER per connector (CodeBuild's concurrent build limit is the backstop); see Environment Variables. They spend no pipelines quota."
        },
        {
          "type": "text",
          "content": "The default connector"
        },
        {
          "type": "text",
          "content": "An organization with several account connectors can make one its default: Make default in its row on the Account connectors page (or pipeline-manager infra setup-account --default), cleared with Clear default — both org_settings:write with a step-up, audited as pipeline.runner.default.set / .clear. A team may make a parent's connector its default when the parent shares deploys with teams. An organization with exactly one connector has it as its default without setting anything. When nobody names a connector — the create form's Deploy with, a pipeline's Deploy panel, a deploy through the API (POST /pipelines/:id/deploys without runnerId), the Source connection list and the private-repository reads — the platform chooses in this order, each only when that connector can do the job (healthy, allowed for the pipeline's name and region, shared with your team): for a pipeline that reads its source through an AWS CodeConnections connection, a connector in the connection's AWS account that allows the connection's region, in that region (its last deploy connector when that one is, else the default or the connector you last deployed through when one of them is, else the first) — a connector in another AWS account, or one that does not allow the connection's region, is not offered for that pipeline (its reason: \"It's in another AWS account or region than the pipeline's source connection\", source_connection; a connector that is not healthy, has deploys off or isn't shared with your team keeps that reason instead, and a connector whose account isn't known yet is judged by its regions only), a connector that can deploy it is offered only the connection's region (connections are regional), and a deploy naming another connector is refused up front (RUNNER_NOT_DEPLOYABLE, reason source_connection) as is one to another region (SOURCE_CONNECTION_WRONG_REGION), before anything is queued; then the pipeline's own last deploy connector (and region), the default (in its home region when it may deploy there), the only connector that can, the connector you last deployed through; otherwise you choose (the API answers 409 DEPLOY_RUNNER_REQUIRED). A default passed over is said with its reason (\"Prod, your default connector, can't deploy it. Its pipeline-name allowlist does not cover this pipeline's name.\"). Revoking the default connector, or its owner un-sharing its deploys with teams, removes it as anyone's default."
        },
        {
          "type": "text",
          "content": "Purging a deployed pipeline"
        },
        {
          "type": "text",
          "content": "Deleting a pipeline never touches its stack. Purging it (hard delete, from Recently deleted) asks its linked connector, when that connector has deploys enabled, to run the same project in undeploy mode, which deletes the stack only if it is tagged pb.pipeline-id for this pipeline; the outcome is audited pipeline.undeploy.complete. The delete dialog and the Recently deleted purge dialog state which of the two will happen (each deleted row carries its deployment: the stack, the linked connector and stackRemovedOnPurge), and after a purge the panel shows the result: the undeploy requested through the connector, or the stack retained and why (no connector linked, deploys not enabled on it, the connector being upgraded (runner_upgrading), a toolchain too old for the undeploy job, or no stack recorded). A pipeline whose stack no connector can remove keeps it: the purge is refused (409, details.stackRetainedReason) until you remove the stack with cdk destroy or in the CloudFormation console and deregister it (or purge with ?force=true once it is gone). The retention sweep (SOFT_DELETE_RETENTION_DAYS) never purges such a pipeline on its own: a deleted pipeline that is still registered as deployed, or has a deploy through a connector in flight, is kept past its purge date until you purge it by hand."
        },
        {
          "type": "text",
          "content": "The deploy alerts (RunnerDeployGrantReuse, RunnerDeployPlatformFailures, RunnerDeployStuck) are in Deploy Operations."
        },
        {
          "type": "text",
          "content": "Self-upgrade (opt-in)"
        },
        {
          "type": "text",
          "content": "By default a connector is upgraded the way it was installed: someone with AWS credentials for its account re-runs setup-account with a newer pipeline-manager. With self-upgrade turned on, an org admin can instead click Upgrade on the dashboard and the connector installs the newer release itself, in its own account, with its own role. The platform still holds no AWS access: it only asks the connector to upgrade to a version number. Everything that decides whether that version is installed, and what it may change, runs inside your account and was put there by a person."
        },
        {
          "type": "text",
          "content": "Turning it on"
        },
        {
          "type": "code",
          "content": "# With credentials for the connector's account, as an update of the existing connector (re-state its other flags):\npipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --self-upgrade --dry-run\npipeline-manager infra setup-account --region us-east-1 --regions us-east-1,eu-west-2 --self-upgrade\npipeline-manager infra setup-account --region us-east-1 --self-upgrade --self-upgrade-min-release-age 72   # only releases at least 3 days old",
          "language": "bash"
        },
        {
          "type": "list",
          "items": [
            "--self-upgrade needs the connector's request handler (it is refused with --no-runner). Re-running setup-account without it turns self-upgrade off and deletes everything below.",
            "--self-upgrade-min-release-age <hours> (0-720, default 24) is the youngest release an upgrade installs, counted from its npm publish time. It applies only with --self-upgrade.",
            "The connector's next pong reports the capability upgrade:1; from then on Account connectors offers the one-click upgrade for it.",
            "With --deploy and no --permissions-boundary, setup-account warns. The connector boundary (below) must then let the deploy job assume the account's CDK bootstrap roles, which are admin-equivalent, so a malicious release installed by an upgrade could reach account admin. Pass an operator boundary (--permissions-boundary <arn>) for a connector that has both.",
            "Fewer pipeline-name prefixes. The connector boundary is one IAM managed policy (6,144 characters at most) and grows with each --allowed-prefixes entry, so a self-upgrade connector always fits 6 prefixes even at the 100-character maximum (about 16 of 20 characters, 19 of 10). setup-account measures the boundary for the prefixes you pass and refuses --self-upgrade up front, before any AWS call, when it would not fit."
          ]
        },
        {
          "type": "text",
          "content": "What it adds to the stack, all under the EnableSelfUpgrade parameter (default false; condition UseSelfUpgrade, which also needs the request handler (no --no-runner) and TemplateBucket):"
        },
        {
          "type": "table",
          "headers": [
            "Part",
            ""
          ],
          "rows": [
            [
              "UpgradeProject",
              "AWS::CodeBuild::Project pipeline-builder-runner-upgrade-<runnerId> (output UpgradeProjectName): the managed image aws/codebuild/amazonlinux-x86_64-standard:5.0 with Node.js 20, never privileged, TimeoutInMinutes 40, QueuedTimeoutInMinutes 10, ConcurrentBuildLimit 1, no source or artifacts. Its small buildspec, defined in the template, downloads the pinned job script, checks its sha256 against UpgradeJobSha256 and runs it; a missing or changed script is not run (UPGRADE_JOB_TAMPERED)."
            ],
            [
              "UpgradeRole",
              "pb-runner-upgrade-<runnerId>, trusted by CodeBuild for this project only. It executes the upgrade's change set with its own credentials, so it carries name-scoped permissions on the connector's own resources (its functions, roles, projects, queues, rules, parameters and log groups). IAM writes on connector roles are allowed only when they keep the connector boundary attached; every iam:* action on UpgradeRole itself and on ConnectorBoundaryPolicy is denied, as is iam:DeleteRolePermissionsBoundary. CloudFormation: create, describe, execute and delete change sets named pb-upgrade-* on its own stack only, and no cloudformation:UpdateStack or SetStackPolicy. S3: read the job script under pipeline-builder-account/upgrade-job/<runnerId>/ (no write there) and write rendered templates under pipeline-builder-account/upgrade/<runnerId>/. lambda:UpdateFunctionCode on the request-handler, events and renew functions. Your --permissions-boundary, when set."
            ],
            [
              "UpgradeLogGroup",
              "/aws/codebuild/pipeline-builder-runner-upgrade-<runnerId>, 90-day retention."
            ],
            [
              "ConnectorBoundaryPolicy",
              "An IAM managed policy set as the permissions boundary of every connector role (the request-handler, events, renew, inspect and deploy roles), the union of what those roles need. Your own --permissions-boundary, when given, is used instead. An upgrade can create or change a connector role only with this boundary on it."
            ],
            [
              "RunnerRole additions",
              "codebuild:StartBuild, BatchGetBuilds and ListBuildsForProject on the upgrade project only (no StopBuild), with explicit denies on any StartBuild that overrides the buildspec, source, image, privileged mode or service role, or sets an environment variable other than PB_REQUEST_ID and PB_TARGET_VERSION. The request-handler function gets UPGRADE_ENABLED and UPGRADE_PROJECT_NAME."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Parameters: EnableSelfUpgrade, TemplateBucket (the home region's CDK bootstrap bucket, which setup-account already uses for the template), SelfUpgradeMinReleaseAgeHours, UpgradeJobKey and UpgradeJobSha256 (setup-account uploads its own dist/lambda/runner-upgrade-job.js to s3://<TemplateBucket>/pipeline-builder-account/upgrade-job/<runnerId>/<sha256>.js before deploying and passes both). A stack rule refuses EnableSelfUpgrade=true without the request handler, the bucket or the job script. None of these resources is retained: they are deleted with the stack, and remove-account needs no extra step."
        },
        {
          "type": "text",
          "content": "The stack policy is locked. After the update, setup-account sets a stack policy that also denies any update of UpgradeRole, UpgradeProject, UpgradeLogGroup and ConnectorBoundaryPolicy. Before its own next update it sets the unlocked policy (a person running setup-account may change that machinery), and locks it again afterwards. An upgrade refuses to start when the lock is missing (UPGRADE_STACK_POLICY_MISSING)."
        },
        {
          "type": "text",
          "content": "Only the home-region stack is upgraded. The reporting forwarder stacks in the connector's other --regions are not touched by a self-upgrade; they change only when setup-account runs."
        },
        {
          "type": "text",
          "content": "The functions report the version compiled into them. Every connector function reports the pipeline-manager version built into its bundle (there is no RUNNER_VERSION environment variable), so an upgrade whose stack updated but whose code did not is detected (UPGRADE_VERSION_NOT_REPORTED)."
        },
        {
          "type": "text",
          "content": "Upgrading from the dashboard"
        },
        {
          "type": "text",
          "content": "The Account connectors page (/dashboard/runners, org_settings:write) shows each connector's version against the latest version. The latest version is the pipelineManager version of your organization's effective managed toolchain release, when it is a stable x.y.z: an organization pinned to an older release is offered that release's version, not npm's newest. There are no new environment variables."
        },
        {
          "type": "text",
          "content": "For a connector that reports upgrade:1, is healthy and is behind, Upgrade asks for a step-up and starts the upgrade (POST /api/pipelines/runners/:id/upgrade). A release younger than 24 hours shows One-click upgrade available from <time> instead (the platform cannot see a per-stack --self-upgrade-min-release-age, so it always waits 24 hours; the job in your account enforces the stack's own value). The page then follows the upgrade's stages every 5 seconds until it finishes. A connector set up without --self-upgrade shows the guided command instead (see Upgrading by hand). A connector a parent org shares with a team is listed \"Managed by <org>\"; only its owner upgrades it. A connector that is behind counts under the Update available tile and filter. While its upgrade is in flight, the connector's Rename, Revoke, Test, Confirm new account and sharing toggles are locked, with the reason shown."
        },
        {
          "type": "text",
          "content": "Upgrade all. When at least two of your organization's own connectors can be upgraded with one click, the toolbar shows Upgrade all. One step-up dialog lists them; each upgrade then starts and is followed like a single one, and each connector that could not start is listed with its reason (for example past your organization's 3 upgrades per hour, RUNNER_UPGRADE_RATE_LIMITED). It is one request, POST /api/pipelines/runners/upgrades { runnerIds } (1-20 connectors), because a step-up token is single-use: its jti is consumed by the first request, so upgrading several connectors behind one confirmation needs one route. The connectors are requested one at a time in the order listed, so the hourly limit is spent in that order. The answer is 200 with one result per connector: its queued upgrade, or the refusal POST /api/pipelines/runners/:id/upgrade would have answered for it. A missing or unreadable signing key refuses the whole request, as it does a single upgrade. Each connector is audited pipeline.runner.upgrade.request on its own, with details.bulk: true and a details.batchId shared by the whole batch."
        },
        {
          "type": "text",
          "content": "What happens:"
        },
        {
          "type": "list",
          "items": [
            "The platform checks, then asks. The connector must be your own, active, healthy, on its pinned account, report upgrade:1, and be behind the target; the target release must be at least 24 hours old; nothing may be in flight on it (a deploy, an undeploy or a connection inspection: RUNNER_BUSY); and your organization may request at most 3 upgrades per hour (RUNNER_UPGRADE_RATE_LIMITED; the limiter fails closed, and a refused or reused request spends no slot). An upgrade already in flight is returned again (reused: true): the database holds at most one per connector. The platform then sends ONE signed upgrade { targetVersion } request whose request id is the upgrade id. Refusals are audited (pipeline.runner.upgrade.request, outcome failure).",
            "The connector starts the build. It refuses when self-upgrade is not enabled (UPGRADE_NOT_ENABLED, and the platform drops the connector's stored upgrade:1), when the target is not a stable version newer than its own compiled version (UPGRADE_VERSION_REFUSED), or when another upgrade build is running (UPGRADE_IN_PROGRESS). Otherwise it calls StartBuild on the upgrade project with the upgrade id as the idempotency token and only PB_REQUEST_ID and PB_TARGET_VERSION set, and answers upgrading with the build id.",
            "The platform follows it. Every 20 seconds it sends a signed upgrade_status; the connector answers the build's state, stage and result code only (never a log line, message or ARN). A succeeded build is confirmed with a signed test ping, which must report the target version. An upgrade still unfinished 45 minutes after it was requested fails UPGRADE_TIMED_OUT. Transport errors only reschedule the next read.",
            "It finishes once. The result is audited (pipeline.runner.upgrade.complete, by the system actor) and your organization's admins are notified (inbox, email and webhooks): Upgraded account connector \"<name>\" to pipeline-manager <version>, or Upgrading … failed with the failure's one-line title and, when a person must act, the setup-account command to run. Never a URL or an AWS account id."
          ]
        },
        {
          "type": "text",
          "content": "While an upgrade is requested or running, new deploys routed to that connector are refused with 409 RUNNER_UPGRADING (deploy again once it finishes; the deploy panel lists the connector with the reason runner_upgrading and never preselects it). A purge sends it no undeploy either: the stack is retained with the reason runner_upgrading, so the purge is refused (409, details.stackRetainedReason) until the upgrade finishes and you purge again (or you remove the stack by hand and purge with ?force=true). Runs, stops, status reads, source listings and repository reads keep working."
        },
        {
          "type": "text",
          "content": "What the upgrade job does"
        },
        {
          "type": "text",
          "content": "The job runs in the upgrade project with UpgradeRole's credentials, talks to AWS only through the aws CLI and to nothing on the internet but https://registry.npmjs.org. Each stage is reported as it starts (PB_UPGRADE_STAGE), and the end reports one result code (PB_UPGRADE_RESULT) from a fixed list:"
        },
        {
          "type": "table",
          "headers": [
            "Stage",
            "What it checks or does"
          ],
          "rows": [
            [
              "starting",
              "Every input from the project's environment is well formed, and the running job script is the pinned one."
            ],
            [
              "resolving",
              "Its own stack is in a *_COMPLETE state; the stack policy carries the lock; the target exists in the registry's packument for @pipeline-builder/pipeline-manager, is a stable x.y.z, is newer than the stack's PipelineManagerVersion, and was published at least SelfUpgradeMinReleaseAgeHours ago."
            ],
            [
              "verifying",
              "Downloads the tarball (served by registry.npmjs.org only), checks its sha512 against dist.integrity, the registry's ECDSA signature over it (npm's keys from registry.npmjs.org/-/npm/v1/keys), and its npm provenance attestation: the registry must list one for that exact version, and its in-toto SLSA v1 statement must name the tarball's sha512 and say it was built by GitHub Actions from https://github.com/pipeline-builder-holdings/pipeline-builder, workflow .github/workflows/release.yml. Then it reads only package.json (which must declare pipelineBuilder.selfUpgradeProtocol 1), the new release's template renderer and its three function bundles; nothing else in the tarball is used."
            ],
            [
              "rendering",
              "Runs the NEW release's template renderer sandboxed: Node's permission model (it may read only its own file; no child processes, workers or native addons), an empty environment (no AWS credentials), 60 seconds and 2 MB of output at most. It gets the stack's current parameters and returns the new template."
            ],
            [
              "validating",
              "Replaces the locked resources with their live definitions, then checks the template statically: no IAM users, groups, access keys, instance profiles, inline or new managed policies, custom resources, nested stacks, macros or layers; every role keeps the live boundary; trust and resource policies admit only allowlisted AWS services, the account itself or the connector's own roles; functions run inline zip code. Uploads it under pipeline-builder-account/upgrade/<runnerId>/, creates change set pb-upgrade-<id> keeping every parameter except PipelineManagerVersion, and refuses a change set that touches a locked resource or replaces or removes the endpoint, the deploy grant key or the reporting queues."
            ],
            [
              "updating_stack",
              "Executes the change set and waits for UPDATE_COMPLETE."
            ],
            [
              "updating_code",
              "Replaces the code of each connector function that exists (request handler, events, renew) with the new release's bundle, three tries each."
            ],
            [
              "done",
              "Result OK (or DRY_RUN_OK for a dry run)."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Result codes"
        },
        {
          "type": "text",
          "content": "The dashboard shows each failure's title, whether trying again can help and, when a person must act in the account, the setup-account command. The build's own log is in the upgrade project's log group, in your account (the platform never reads it)."
        },
        {
          "type": "table",
          "headers": [
            "Code",
            "Meaning",
            "What to do"
          ],
          "rows": [
            [
              "OK",
              "The stack and code were upgraded and the connector reports the new version.",
              "Nothing."
            ],
            [
              "DRY_RUN_OK",
              "A dry run passed every check (infra upgrade-check).",
              "Upgrade from the dashboard when ready."
            ],
            [
              "UPGRADE_VERSION_NOT_FOUND",
              "The target is not on the npm registry (or has no publish time).",
              "Check the organization's toolchain release; nothing changed."
            ],
            [
              "UPGRADE_NOT_NEWER",
              "The stack already runs the target or a newer one.",
              "Nothing; the dashboard catches up on the next ping."
            ],
            [
              "UPGRADE_PRERELEASE_REFUSED",
              "The target is not a stable x.y.z.",
              "Pre-releases are never installed by an upgrade; use setup-account."
            ],
            [
              "UPGRADE_RELEASE_TOO_NEW",
              "The release is younger than the stack's SelfUpgradeMinReleaseAgeHours.",
              "Try again later."
            ],
            [
              "UPGRADE_REGISTRY_UNREACHABLE",
              "registry.npmjs.org could not be reached from the build, or the build could not start.",
              "Check the project's network egress; try again."
            ],
            [
              "UPGRADE_INTEGRITY_FAILED",
              "The tarball does not match its dist.integrity, is not served by registry.npmjs.org, or cannot be read.",
              "Do not install it. Report it as a security problem."
            ],
            [
              "UPGRADE_SIGNATURE_FAILED",
              "npm's registry signature over the release did not verify.",
              "As above."
            ],
            [
              "UPGRADE_PROVENANCE_FAILED",
              "The release has no provenance attestation, or it does not name the tarball, the repository or the release workflow.",
              "As above, unless it is a release from before provenance (see below)."
            ],
            [
              "UPGRADE_PROTOCOL_MISMATCH",
              "The release speaks another self-upgrade protocol, or lacks a file the job needs.",
              "Run the guided setup-account command."
            ],
            [
              "UPGRADE_JOB_TAMPERED",
              "The installed job script, or an input of the upgrade project, is not what setup-account pinned.",
              "Someone changed the account: find out who, then re-run setup-account --self-upgrade."
            ],
            [
              "UPGRADE_RENDER_FAILED",
              "The new release's renderer failed, timed out, wrote too much or answered malformed output.",
              "Run the guided setup-account command."
            ],
            [
              "UPGRADE_TEMPLATE_REFUSED",
              "The new template, or its change set, changes what an upgrade may not (locked resources, IAM shape, replacements), or CloudFormation refused the change set.",
              "Run the guided setup-account command (a person reviews and applies the change)."
            ],
            [
              "UPGRADE_NEEDS_OPERATOR",
              "The release adds a parameter without a default, or a resource type the stack does not have yet.",
              "Run the guided setup-account command."
            ],
            [
              "UPGRADE_STACK_BUSY",
              "The stack is being updated by something else (not *_COMPLETE).",
              "Wait for that update, then try again."
            ],
            [
              "UPGRADE_STACK_POLICY_MISSING",
              "The stack policy lock is missing.",
              "Re-run setup-account --self-upgrade, which sets it."
            ],
            [
              "UPGRADE_STACK_FAILED",
              "The change set failed to execute and the stack rolled back.",
              "Read the stack events, then run the guided setup-account command."
            ],
            [
              "UPGRADE_CODE_FAILED",
              "The stack updated but a function's code did not (clicking again would answer UPGRADE_NOT_NEWER).",
              "Run the guided setup-account command."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Recorded by the platform itself, or answered by the connector:"
        },
        {
          "type": "table",
          "headers": [
            "Code",
            "Meaning",
            "What to do"
          ],
          "rows": [
            [
              "UPGRADE_TIMED_OUT",
              "The upgrade did not finish within 45 minutes of the request.",
              "Check the build in the account; try again."
            ],
            [
              "UPGRADE_JOB_ERROR",
              "The upgrade build ended (failed, faulted or stopped) without a result code: the job crashed or was stopped before it could report one; stage says how far it got.",
              "Read the build log in the account, then try again (or run infra upgrade-check)."
            ],
            [
              "UPGRADE_VERSION_NOT_REPORTED",
              "The build succeeded, but the connector's test ping does not report the target version (its stack updated, its code did not).",
              "Run the guided setup-account command."
            ],
            [
              "UPGRADE_NOT_ENABLED",
              "The stack was set up without --self-upgrade (the platform drops the stored upgrade:1).",
              "Re-run setup-account --self-upgrade."
            ],
            [
              "UPGRADE_IN_PROGRESS",
              "Another upgrade build is running in the account's upgrade project.",
              "Wait, then try again."
            ],
            [
              "UPGRADE_VERSION_REFUSED",
              "The connector refused the target (not stable, or not newer than its compiled version).",
              "Nothing to do from the dashboard."
            ],
            [
              "UPGRADE_BUILD_NOT_FOUND",
              "The connector has no record of this upgrade's build.",
              "Try again."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Any other connector or delivery code (for example SIGNATURE_INVALID, RUNNER_REVOKED) means the request did not get through; the dashboard says so and offers to try again."
        },
        {
          "type": "text",
          "content": "Upgrading by hand"
        },
        {
          "type": "text",
          "content": "Without upgrade:1, or when an upgrade needs a person, the dashboard shows the command that upgrades the connector by hand, with every value filled in, to run with credentials for its AWS account:"
        },
        {
          "type": "code",
          "content": "npx @pipeline-builder/pipeline-manager@<latest> infra setup-account --region <home region> [--regions <its regions>] --account <connector id> [--allowed-prefixes <its prefixes>] [--no-reporting] [--deploy] [--self-upgrade]",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "It re-states the connector's regions, prefixes (never *), reporting and deploys, and carries --self-upgrade for a connector that already has it, so the run keeps it on; add --self-upgrade to turn it on. As with every re-run, setup-account lists any other setting it would change and asks first."
        },
        {
          "type": "text",
          "content": "Checking an upgrade first: infra upgrade-check"
        },
        {
          "type": "code",
          "content": "pipeline-manager infra upgrade-check --account <connector id or name> [--version 6.6.0] [--region us-east-1] [--json] [--profile customer-account]",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "A dry run with your own AWS credentials: it finds the connector's stack (the given or default region first, then every enabled region), requires EnableSelfUpgrade, and starts the upgrade project with PB_DRY_RUN=true and the version (--version, default npm's latest stable). The job runs every check a real upgrade runs, creates and describes the change set, prints its change summary, deletes it and reports DRY_RUN_OK. The command prints the stage, the result code with its title, the last 100 lines of the build log and the console link; it exits non-zero unless the result is DRY_RUN_OK. Nothing is changed and no platform write is made, so no step-up is needed (a connector name is looked up on the platform; an id needs no platform call). Only upgrade-check, with a person's credentials, can start a dry run: the connector's role can set no variable but PB_REQUEST_ID and PB_TARGET_VERSION. Not to be confused with the global pipeline-manager --upgrade-check, which checks whether the CLI on your machine is current (see Upgrading)."
        },
        {
          "type": "text",
          "content": "Trust model"
        },
        {
          "type": "table",
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "What the platform can ask for",
              "A version number. It cannot choose where the code comes from, what is checked or what the stack may become. The connector refuses anything but a stable version newer than its own."
            ],
            [
              "Where the code comes from",
              "@pipeline-builder/pipeline-manager on registry.npmjs.org only (packument, tarball, signing keys and attestations; redirects refused)."
            ],
            [
              "What a release must prove",
              "The tarball's sha512 equals dist.integrity; npm's registry signature verifies; its provenance attestation names that sha512, the repository pipeline-builder-holdings/pipeline-builder and the workflow .github/workflows/release.yml; it is at least 24 hours old (your --self-upgrade-min-release-age)."
            ],
            [
              "What the new release's code runs with",
              "Its template renderer runs sandboxed, with no credentials and read access to its own file only. Its function bundles are installed only after the template passes the guard."
            ],
            [
              "What decides",
              "The job script you installed with setup-account, pinned by sha256 in the stack; never code from the new release. It changes only when a person re-runs setup-account."
            ],
            [
              "What an upgrade can change",
              "Not the upgrade machinery: the stack policy locks UpgradeRole, UpgradeProject, UpgradeLogGroup and ConnectorBoundaryPolicy, the guard copies their live definitions, and UpgradeRole has no cloudformation:UpdateStack or SetStackPolicy and cannot change its own permissions or the boundary. Every connector role it creates or changes keeps the boundary."
            ],
            [
              "What the connector can start",
              "One build of the fixed upgrade project, overriding only PB_REQUEST_ID and PB_TARGET_VERSION (IAM denies every other override); no StopBuild."
            ],
            [
              "What the platform learns",
              "The build id, its state, stage and a result code from a fixed list. Never a log line, a message or an ARN."
            ]
          ]
        },
        {
          "type": "text",
          "content": "Releases up to 6.5.25 carry no provenance. They were published before the release workflow attested its packages, so an upgrade to any of them fails UPGRADE_PROVENANCE_FAILED. The first release a connector can self-upgrade to is the first one the fixed release workflow publishes; until then, upgrade by hand."
        },
        {
          "type": "text",
          "content": "The risks that remain are listed in the security policy."
        },
        {
          "type": "text",
          "content": "Two-account smoke test"
        },
        {
          "type": "text",
          "content": "deploy/bin/runner-smoke.sh checks the whole path by hand, against a real platform and a real target account: the dry run, the install, the connector turning active, the org's active signing key, the connector's own JWKS publishing it (fetched with no token, and checked to carry no private key member), a Run through the API, and the run request reaching started with an execution id. It prints PASS or FAIL per step and exits non-zero at the first failure, running nothing after it."
        },
        {
          "type": "code",
          "content": "export PLATFORM_TOKEN=...          # an org admin's token; never pass it as a flag\nexport PLATFORM_PASSWORD=...       # for setup-account's step-up (or --step-up totp|browser)\ndeploy/bin/runner-smoke.sh --platform-url https://platform.example --profile target-account \\\n  --region us-east-1 --pipeline-id <pipelineId> --stop --teardown",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "The pipeline must already be deployed in the target account. --stop also stops the execution the Re-run started and waits for stopped; --teardown finally runs remove-account (it does not run after a failure; the script prints the command instead). --name (default smoke), --regions, --allowed-prefixes and --step-up are passed to setup-account; RUNNER_SMOKE_PM points it at a local build (node packages/pipeline-manager/dist/index.js). The token is read from PLATFORM_TOKEN (or PLATFORM_TOKEN_FILE) and reaches curl on stdin, never on a command line; the connector's endpoint is never printed, and every relayed line has the token and any Function URL or API Gateway host masked."
        }
      ],
      "anchor": "cross-account-connector",
      "subAnchors": [
        "one-connector-per-aws-account-per-organization",
        "linking-pipelines-to-connectors",
        "the-account-connectors-page",
        "a-run-request-end-to-end",
        "trust-model",
        "threats-and-mitigations",
        "finding-the-pipeline-tag-lookup",
        "the-stack",
        "endpoint-protection-function-url-or-api-gateway",
        "how-install-works",
        "without-the-platform-pipeline-run-pipeline-stop",
        "teardown-2",
        "connector-metrics-and-alerts",
        "deploying-a-pipeline-through-a-connector",
        "trust-model-1",
        "threats-and-mitigations-1",
        "what-deploy-adds-to-the-stack",
        "turning-deploys-on",
        "the-default-connector",
        "purging-a-deployed-pipeline",
        "self-upgrade-opt-in",
        "turning-it-on",
        "upgrading-from-the-dashboard",
        "what-the-upgrade-job-does",
        "result-codes",
        "upgrading-by-hand",
        "checking-an-upgrade-first-infra-upgrade-check",
        "trust-model-2",
        "two-account-smoke-test"
      ]
    },
    {
      "id": "report-api-endpoints",
      "title": "Report API Endpoints",
      "blocks": [
        {
          "type": "text",
          "content": "All endpoints require authentication and org context. Time range defaults to last 30 days. These are the core execution and plugin reports; the full set (DORA, flaky stages, error patterns, …) is in API Reference → Reporting Endpoints."
        },
        {
          "type": "text",
          "content": "Pipeline Execution Reports"
        },
        {
          "type": "table",
          "headers": [
            "Endpoint",
            "Description",
            "Query Params"
          ],
          "rows": [
            [
              "GET /api/reports/execution/count",
              "Execution count per pipeline with status breakdown",
              "—"
            ],
            [
              "GET /api/reports/execution/success-rate",
              "Pass/fail rate over time",
              "interval, from, to, tz, weekStart"
            ],
            [
              "GET /api/reports/execution/duration",
              "Average/min/max/p95 execution duration",
              "from, to"
            ],
            [
              "GET /api/reports/execution/stage-failures",
              "Stage failure heatmap",
              "from, to"
            ],
            [
              "GET /api/reports/execution/stage-bottlenecks",
              "Slowest stages per pipeline",
              "from, to"
            ],
            [
              "GET /api/reports/execution/action-failures",
              "Action/step failure rate",
              "from, to"
            ],
            [
              "GET /api/reports/execution/errors",
              "Error categorization (top N), across every org (operator only)",
              "from, to, limit"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin Reports"
        },
        {
          "type": "table",
          "headers": [
            "Endpoint",
            "Description",
            "Query Params"
          ],
          "rows": [
            [
              "GET /api/reports/plugins/summary",
              "Plugin inventory (total/active/public/private)",
              "—"
            ],
            [
              "GET /api/reports/plugins/distribution",
              "Type and compute distribution",
              "—"
            ],
            [
              "GET /api/reports/plugins/versions",
              "Version counts per plugin name",
              "—"
            ],
            [
              "GET /api/reports/plugins/build-success-rate",
              "Docker build success rate over time",
              "interval, from, to, tz, weekStart"
            ],
            [
              "GET /api/reports/plugins/build-duration",
              "Build time per plugin",
              "from, to"
            ],
            [
              "GET /api/reports/plugins/build-failures",
              "Build failure reasons (top N), across every org (operator only)",
              "from, to, limit"
            ],
            [
              "GET /api/reports/plugins/runtime-success-rate",
              "Runtime success rate per plugin version (pipeline runs)",
              "from, to, name, publisher, version"
            ],
            [
              "GET /api/reports/plugins/runtime-duration",
              "Runtime p50/p95 duration per plugin version",
              "from, to, name, publisher, version"
            ]
          ]
        },
        {
          "type": "text",
          "content": "Plugin runtime telemetry. The runtime reports describe how plugins behave when your pipelines run them. The build reports cover building the plugin images. In the dashboard, Reports → Plugins → Runs shows both runtime reports as one table per plugin version (runs, success rate, p50/p95 duration, last run), with CSV export. Here is how the data gets there:"
        },
        {
          "type": "list",
          "items": [
            "When pipeline-manager pipeline deploy synthesizes a pipeline, it records a step manifest: which plugin (publisher, name, version, image digest) each CodePipeline stage and action runs. It writes it as pb-step-manifest.json in the cloud assembly.",
            "After the deploy, the manifest is sent with the POST /api/pipelines/registry registration. The platform re-reads name, version and digest from the plugin row (the CLI's claim isn't trusted), then replaces the pipeline's rows in pipeline_step_manifests.",
            "Event ingest joins each ACTION/BUILD event on (pipeline, stage, action). It stamps plugin_publisher, plugin_name and plugin_version onto pipeline_events."
          ]
        },
        {
          "type": "list",
          "items": [
            "A run is a terminal ACTION event: SUCCEEDED or FAILED. Canceled and superseded actions aren't counted.",
            "publisher is pipeline-builder for the Official catalog and empty for your org's own plugins. To select only your own plugins, pass ?publisher= with an empty value.",
            "A pipeline whose registration was skipped (no pipeline_registry:write key) has no manifest, so its events carry no plugin until it is deployed with one.",
            "These reports are rollup-aware (?includeDescendants=true with reports:rollup) and capped by your retention window."
          ]
        },
        {
          "type": "text",
          "content": "Common query parameters:"
        },
        {
          "type": "table",
          "headers": [
            "Param",
            "Values",
            "Default"
          ],
          "rows": [
            [
              "interval",
              "day, week, month, quarter",
              "week"
            ],
            [
              "from",
              "ISO 8601 timestamp",
              "30 days ago"
            ],
            [
              "to",
              "ISO 8601 timestamp",
              "now"
            ],
            [
              "limit",
              "integer",
              "20"
            ]
          ]
        }
      ],
      "anchor": "report-api-endpoints",
      "subAnchors": [
        "pipeline-execution-reports",
        "plugin-reports"
      ]
    },
    {
      "id": "access-points",
      "title": "Access Points",
      "blocks": [
        {
          "type": "text",
          "content": "After deployment, access services at:"
        },
        {
          "type": "table",
          "headers": [
            "Service",
            "Path"
          ],
          "rows": [
            [
              "Application",
              "/"
            ],
            [
              "Reports Dashboard",
              "/dashboard/reports"
            ],
            [
              "Observability (native)",
              "/dashboard/observability"
            ],
            [
              "Registry UI",
              "/dashboard/registry (registry:read)"
            ],
            [
              "PgAdmin",
              "/pgadmin/ — only with ADMIN_CONSOLES_ENABLED=true"
            ],
            [
              "Mongo Express",
              "/mongo-express/ — same"
            ],
            [
              "Grafana",
              "/grafana/ — same (then its own login, GRAFANA_ADMIN_USER / GRAFANA_ADMIN_PASSWORD)"
            ],
            [
              "Kiali (mesh graph)",
              "/kiali/ — same (read-only)"
            ],
            [
              "RustFS console (object store)",
              ":9001, not a path — https://<domain>:9001/rustfs/console/ on ec2; on eks kubectl port-forward -n pipeline-builder svc/nginx 9001:9001 (same ADMIN_CONSOLES_ENABLED gate, needs objectstore_console:open). Listed as a tile on the dashboard's Operator consoles card, which renders the link on ec2 and the command on eks"
            ]
          ]
        },
        {
          "type": "text",
          "content": "The admin consoles are on by default on AWS (ADMIN_CONSOLES_ENABLED=true; set it false in .env and re-run setup to make the routes 404). Every request to them first passes an nginx auth_request to platform GET /admin/console-check — a live session holding that console's own permission, with the system org as the active org, at AAL2 — with the token taken from the pb_admin_console cookie and stripped before the console sees the request. The permission is one of three, by blast radius: observability_console:open (Grafana, Kiali), database_console:open (pgAdmin, mongo-express) or objectstore_console:open (RustFS). All three are system-org-only, a superadmin holds every one implicitly, and the seeded Console Administrator Role carries all three — see Roles & Permissions."
        },
        {
          "type": "text",
          "content": "Opening a console goes through POST /api/admin/console-session, which re-checks all three conditions, writes one admin.console.session audit row naming the class entered, and returns the cookie itself. It is the only record of an admitted console session: the gateway's auth_request fires on every asset a console loads, so auditing the check instead would write dozens of rows per page view. Query it with action=admin.console.session to answer \"who opened pgAdmin, and when\". For occasional use prefer kubectl -n pipeline-builder port-forward svc/grafana 3000."
        },
        {
          "type": "text",
          "content": "The RustFS object-store console rides the same flag and the same auth_request, but on its own port rather than a path, because its UI resolves its API endpoints from window.location, and its S3 client uses the bare origin — ListBuckets is GET / and objects are /<bucket>/..., with the admin API at /rustfs/admin/v3/*. Mounted under /rustfs/console/ on the gateway its assets would load and every one of those calls would hit the platform instead. On ec2 the ALB gets a second HTTPS listener on 9001 (same ACM cert) bridged to the nginx NodePort 30901, so it is https://<domain>:9001/rustfs/console/. On eks there is deliberately no such listener: an ALB rule cannot be scoped to a listener, and the alternatives (group.name IngressGroup, or a second LoadBalancer Service) are unverified on EKS Auto Mode's own ALB controller — a silently ignored group.name would provision a second ALB on a DNS name the cert does not cover. nginx still serves the port, so reach it with kubectl port-forward -n pipeline-builder svc/nginx 9001:9001. Either way it can LIST and DELETE objects in the registry, Loki, Thanos, plugin-build and audit-chain buckets, so treat it as at least as powerful as /pgadmin/."
        },
        {
          "type": "text",
          "content": "After every provision the setup scripts run deploy/bin/post-provision-smoke.sh: a test alert through Alertmanager to Slack, a test email through platform, the managed toolchain default, and a probe that a connection the NetworkPolicies deny is actually denied. There is no CodePipeline check: the platform holds no CodePipeline access (deploy/bin/runner-smoke.sh covers the connector path). Its warnings are non-fatal — read the summary line."
        }
      ],
      "anchor": "access-points"
    },
    {
      "id": "file-structure",
      "title": "File Structure",
      "blocks": [
        {
          "type": "text",
          "content": "<details> <summary>EC2 deployment files</summary>"
        },
        {
          "type": "code",
          "content": "deploy/aws/ec2/\n├── template.yaml          # CloudFormation stack\n├── .env.example           # Reference config\n├── postgres-init.sql      # Schema + RLS (identical in every target)\n├── mongodb-init.js        # Mongo indexes (identical in every target)\n├── services.txt           # Generated by projen: <kind> <name> <dir>\n├── bin/\n│   ├── setup.sh         # Deploy the stack (from your machine)\n│   ├── bootstrap.sh      # EC2 setup + hardening\n│   ├── startup.sh        # Minikube + K8s deploy + ALB-target iptables bridge\n│   ├── shutdown.sh       # Stop Minikube + remove the iptables rules\n│   ├── boot-recover.sh   # Bring the cluster back after an instance stop/start (systemd)\n│   ├── backup.sh         # Wrapper over deploy/bin/backup.sh\n│   └── restore.sh        # Wrapper over deploy/bin/restore.sh\n├── k8s/                   # Kubernetes manifests\n│   └── kustomization.yaml # Kustomize entry point\n├── nginx/\n│   ├── nginx.conf         # Nginx config (routes; drift-checked against the other targets)\n│   ├── admin-consoles*.conf, rustfs-console*.conf  # Console routes (enabled/disabled variants)\n│   ├── jwt.js             # NJS access-log claim decode (identical in every target)\n│   ├── metrics.js         # NJS gateway request counters (identical in every target)\n│   └── registry-auth.js   # NJS registry token-realm rewrite\n└── config/                # Prometheus, Alloy, Grafana, Loki, Alertmanager, Thanos"
        },
        {
          "type": "text",
          "content": "This target's own copies, read straight out of this tree: postgres-init.sql, services.txt, mongodb-init.js, nginx/jwt.js, nginx/metrics.js and config/{loki,alertmanager,thanos}. They are identical in every target, and test/deploy-contracts fails the build if a copy drifts."
        },
        {
          "type": "text",
          "content": "</details>"
        },
        {
          "type": "text",
          "content": "<details> <summary>EKS deployment files</summary>"
        },
        {
          "type": "code",
          "content": "deploy/aws/eks/\n├── bin/\n│   ├── setup.sh           # Full deploy orchestrator, phases 1-10 (cluster → … → Route 53 → init → smoke)\n│   ├── startup.sh         # Phases 4-8 only (re-apply config / images / manifests)\n│   ├── shutdown.sh        # Teardown (Ingress/ALB → Route 53 → EFS → cluster → ACM)\n│   ├── backup.sh          # Wrapper over deploy/bin/backup.sh\n│   └── restore.sh         # Wrapper over deploy/bin/restore.sh\n├── cluster/\n│   ├── cluster.yaml       # eksctl ClusterConfig (Auto Mode)\n│   ├── addons.yaml        # Cluster addons (incl. aws-efs-csi-driver)\n│   ├── nodeclass.yaml     # NodeClass (NetworkPolicy enforcement)\n│   └── nodepool.yaml      # NodePools (compute ceiling)\n├── k8s/\n│   ├── kustomization.yaml # Standalone manifests (not shared with ec2/minikube)\n│   ├── storageclasses.yaml# pb-ebs (RWO) + pb-efs (RWX)\n│   ├── ingress.yaml       # ALB Ingress → nginx:8080 (ACM TLS at the ALB)\n│   └── *.yaml             # Full workload set, PVC-tuned for multi-node\n├── config/                # Prometheus, Alloy, Grafana, Loki, Alertmanager, Thanos\n├── nginx/                 # nginx.conf, admin-consoles*.conf, rustfs-console*.conf, registry-auth.js, jwt.js, metrics.js\n├── .env.example\n├── postgres-init.sql      # Schema + RLS (identical in every target)\n├── mongodb-init.js        # Mongo indexes (identical in every target)\n├── services.txt           # Generated by projen: <kind> <name> <dir>\n└── mongodb-keyfile        # generated per deploy, gitignored"
        },
        {
          "type": "text",
          "content": "postgres-init.sql, services.txt, mongodb-init.js, jwt.js/metrics.js and the Loki/Alertmanager/Thanos configs are this target's own copies, held identical across targets by test/deploy-contracts."
        },
        {
          "type": "text",
          "content": "</details>"
        }
      ],
      "anchor": "file-structure"
    },
    {
      "id": "troubleshooting",
      "title": "Troubleshooting",
      "blocks": [
        {
          "type": "text",
          "content": "Pods stuck Pending (EC2): Check CPU requests vs instance capacity. kubectl describe pod <name> shows scheduling failures."
        },
        {
          "type": "text",
          "content": "ImagePullBackOff (EC2): Verify GHCR credentials and that iptables rules aren't intercepting minikube's outbound traffic. Authenticate with the GitHub Container Registry first if you haven't already:"
        },
        {
          "type": "code",
          "content": "echo $YOUR_PAT | docker login ghcr.io -u USERNAME --password-stdin",
          "language": "bash"
        },
        {
          "type": "text",
          "content": "YOUR_PAT is a GitHub Personal Access Token with the read:packages scope. The bootstrap.sh and startup.sh scripts pick up GHCR_TOKEN and GHCR_USER env vars to create the in-cluster ghcr-secret automatically."
        },
        {
          "type": "text",
          "content": "GhcrToken rejected with unauthorized or denied: The pre-built images at ghcr.io/pipeline-builder-holdings/* are public — anonymous pulls succeed — but GhcrToken is still requested by the CFN templates because anonymous GHCR pulls are subject to a low per-IP rate limit (60 req/hr) that will trip mid-deploy when EC2 pulls all 10 service images concurrently. Authenticated pulls raise the limit to 5,000 req/hr."
        },
        {
          "type": "text",
          "content": "Use your own GitHub Personal Access Token — do not copy a value from documentation, an example command, or another user's deployment. Tokens that aren't yours will fail (or worse, succeed temporarily and break later when the original owner rotates them). To create your own:"
        },
        {
          "type": "list",
          "items": [
            "Classic PAT (simplest): https://github.com/settings/tokens → \"Generate new token (classic)\" → check only the read:packages scope.",
            "Fine-grained PAT (recommended): https://github.com/settings/personal-access-tokens → \"Generate new token\" → resource owner = your account → permissions: Packages: Read (account permissions, not repo)."
          ]
        },
        {
          "type": "text",
          "content": "Pass it as the GhcrToken CFN parameter or export it as GHCR_TOKEN for bootstrap.sh/startup.sh. There is no username to set — ghcr.io validates only the token for PAT auth, so the deploy uses a fixed internal value."
        },
        {
          "type": "text",
          "content": "If you intentionally want to skip auth for a small test deploy, leave GhcrToken empty and the bootstrap scripts will fall back to anonymous pulls — expect occasional 429s on retry-storms across all 10 services."
        },
        {
          "type": "text",
          "content": "CrashLoopBackOff on observability pods (EC2): Usually hostPath permission issues. Check pod logs. Init containers handle chown for loki (10001) and prometheus (65534)."
        },
        {
          "type": "text",
          "content": "Pods stuck Pending / no nodes (EKS): Karpenter provisions nodes on demand — a brief Pending is normal at cold start. If it persists, check kubectl describe pod <name> for scheduling reasons and kubectl get events -n pipeline-builder. A pb-ebs (RWO) PVC is AZ-pinned, so its pod must schedule in the volume's AZ."
        },
        {
          "type": "text",
          "content": "ALB Ingress has no address (EKS): The AWS Load Balancer Controller provisions the ALB from ingress.yaml. Check kubectl describe ingress pb-ingress -n pipeline-builder for controller events, and that the ACM cert reached ISSUED. The Route 53 alias is only written once the Ingress reports a hostname."
        },
        {
          "type": "text",
          "content": "Certificate / stack hangs in CREATE_IN_PROGRESS: The ACM cert DNS-validates during stack creation (a few minutes). If it never issues, the --hosted-zone-id is wrong or not authoritative for --domain. Check ACM status: aws acm describe-certificate --certificate-arn <arn> (look for DomainValidationOptions[].ValidationStatus)."
        },
        {
          "type": "text",
          "content": "No reporting data after deploy:"
        },
        {
          "type": "list",
          "items": [
            "Verify pipeline-manager infra store-token was run",
            "Check the events Lambda's logs: aws logs tail /aws/lambda/pipeline-builder-events-<suffix> --follow (the suffix is the connector id, or the org id for a reporting-only connector), and the connector's reporting line on the Account connectors page",
            "Check SQS DLQ for failed events",
            "Verify pipeline was deployed after infra setup-account. A pipeline with no pipeline_registry row registers itself on its first event; if it doesn't, the reporting log says Skipped events for unregistered pipeline ids (the pipeline is deleted, belongs to another org, or the pipeline service was unreachable)"
          ]
        }
      ],
      "anchor": "troubleshooting"
    }
  ],
  "sourceDoc": "docs/aws-deployment.md"
};
