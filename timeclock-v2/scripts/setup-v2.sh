#!/usr/bin/env bash
# Time Clock v2 — one-time setup of the new Firebase project.
#
# Before running:
#   1. Create the project in the Firebase console and switch it to the Blaze plan.
#   2. In the Firebase console, open Storage and click "Get started" once (creates the default bucket).
#   3. Install the tools and sign in:
#        npm install -g firebase-tools        && firebase login
#        Google Cloud CLI (cloud.google.com/sdk) && gcloud auth login
#
# Run from the timeclock-v2 folder:
#   bash scripts/setup-v2.sh YOUR_PROJECT_ID
#
# Safe to run again: steps that are already done are skipped.
set -euo pipefail

PROJECT="${1:-}"
REGION="us-east1"
if [[ -z "$PROJECT" ]]; then echo "Usage: bash scripts/setup-v2.sh YOUR_PROJECT_ID"; exit 1; fi
cd "$(dirname "$0")/.."

step(){ printf '\n\033[1;34m▶ %s\033[0m\n' "$1"; }
ok(){ printf '  \033[32m✓ %s\033[0m\n' "$1"; }

step "Using project $PROJECT"
gcloud config set project "$PROJECT" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
ok "Project number $PROJECT_NUMBER"
cat > .firebaserc <<EOF
{
  "projects": {
    "default": "$PROJECT"
  }
}
EOF
ok ".firebaserc points to $PROJECT"

step "Turning on the Google services v2 needs"
gcloud services enable \
  firestore.googleapis.com cloudfunctions.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com run.googleapis.com eventarc.googleapis.com \
  cloudscheduler.googleapis.com secretmanager.googleapis.com iamcredentials.googleapis.com \
  firebaseappcheck.googleapis.com fcm.googleapis.com storage.googleapis.com
ok "Services on"

step "Firestore database (Native mode, $REGION)"
if gcloud firestore databases describe --database='(default)' >/dev/null 2>&1; then
  ok "Already exists"
else
  gcloud firestore databases create --location="$REGION" --type=firestore-native
  ok "Created"
fi

step "Letting the functions create sign-in tokens (Service Account Token Creator)"
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:$SA" --role="roles/iam.serviceAccountTokenCreator" --condition=None >/dev/null
ok "$SA can sign tokens"

step "Nightly backup bucket"
BUCKET="gs://${PROJECT}-backups"
if gcloud storage buckets describe "$BUCKET" >/dev/null 2>&1; then
  ok "Already exists"
else
  gcloud storage buckets create "$BUCKET" --location="$REGION" --uniform-bucket-level-access
  # Keep 30 days of backups, then delete them automatically.
  printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > /tmp/tc-lifecycle.json
  gcloud storage buckets update "$BUCKET" --lifecycle-file=/tmp/tc-lifecycle.json
  ok "Created (keeps 30 days)"
fi
gcloud storage buckets add-iam-policy-binding "$BUCKET" \
  --member="serviceAccount:$SA" --role="roles/storage.admin" >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" \
  --member="serviceAccount:$SA" --role="roles/datastore.importExportAdmin" --condition=None >/dev/null
ok "Functions may write backups"

step "Auto-delete old wrong-PIN counters (TTL on rateLimits.expiresAt)"
gcloud firestore fields ttls update expiresAt --collection-group=rateLimits --enable-ttl --async >/dev/null 2>&1 \
  && ok "TTL policy requested (takes a few minutes)" \
  || echo "  (TTL already set or still pending — fine)"

step "Secret PIN key (PIN_PEPPER)"
if firebase functions:secrets:get PIN_PEPPER --project "$PROJECT" >/dev/null 2>&1; then
  ok "Already set — NOT changed (changing it would break every PIN)"
else
  PEPPER="$(openssl rand -hex 32)"
  printf '%s' "$PEPPER" | firebase functions:secrets:set PIN_PEPPER --data-file=- --project "$PROJECT" >/dev/null
  umask 077
  printf '%s\n' "$PEPPER" > "pin-pepper-${PROJECT}.txt"
  ok "Created. A copy is in pin-pepper-${PROJECT}.txt"
  echo "  → Put that value in your password manager, then DELETE the file."
  echo "    The migration script needs the same value (export PIN_PEPPER=...)."
fi

step "App Check stays OFF until the apps are registered"
if [[ ! -f functions/.env ]] || ! grep -q '^APP_CHECK=' functions/.env; then
  echo "APP_CHECK=off" >> functions/.env
fi
ok "functions/.env has APP_CHECK=off (remove that line once App Check is set up)"

step "Installing, testing and deploying"
(cd functions && npm install --no-audit --no-fund && npm test)
firebase deploy --only firestore,storage,functions --project "$PROJECT" --force
ok "Deployed"

step "Web app settings for web/.env.local"
APP_ID="$(firebase apps:list WEB --project "$PROJECT" 2>/dev/null | awk -F'│' '/[0-9]:[0-9]+:web:/{gsub(/ /,"",$3); print $3; exit}')"
if [[ -z "$APP_ID" ]]; then
  firebase apps:create WEB "Time Clock" --project "$PROJECT" >/dev/null
  APP_ID="$(firebase apps:list WEB --project "$PROJECT" | awk -F'│' '/[0-9]:[0-9]+:web:/{gsub(/ /,"",$3); print $3; exit}')"
fi
firebase apps:sdkconfig WEB "$APP_ID" --project "$PROJECT" > /tmp/tc-sdk.txt
node -e '
const t = require("fs").readFileSync("/tmp/tc-sdk.txt","utf8");
const get = k => (t.match(new RegExp(`"?${k}"?\\s*:\\s*"([^"]+)"`)) || [])[1] || "";
const lines = [
  ["API_KEY","apiKey"],["AUTH_DOMAIN","authDomain"],["PROJECT_ID","projectId"],
  ["STORAGE_BUCKET","storageBucket"],["MESSAGING_SENDER_ID","messagingSenderId"],["APP_ID","appId"],
].map(([a,b]) => `NEXT_PUBLIC_FIREBASE_${a}=${get(b)}`);
lines.push("NEXT_PUBLIC_RECAPTCHA_SITE_KEY=");
require("fs").writeFileSync("web/.env.local", lines.join("\n") + "\n");
'
ok "web/.env.local written"

printf '\n\033[1;32mDone.\033[0m Next:\n'
echo "  1. Save the PIN key in your password manager and delete pin-pepper-${PROJECT}.txt"
echo "  2. Run the rules tests:   cd tests && npm install && npm run test:emulator"
echo "  3. Migration dry runs:    see README section 3"
