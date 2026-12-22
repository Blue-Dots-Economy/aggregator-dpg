#!/usr/bin/env bash
# Asserts the aggregator-portal client issues tokens Signals accepts on its
# forwarded-token path: the signals-api audience and the signals_acting_orgs
# claim (from signalstack_org_id, single value, access token only).
set -euo pipefail
R="${1:-$(dirname "$0")/realm.json}"
P='.clients[] | select(.clientId=="aggregator-portal") | .protocolMappers[]'
jq -e "[$P | select(.protocolMapper==\"oidc-audience-mapper\" and .config[\"included.client.audience\"]==\"signals-api\" and .config[\"access.token.claim\"]==\"true\")] | length == 1" "$R" >/dev/null
jq -e "[$P | select(.protocolMapper==\"oidc-usermodel-attribute-mapper\" and .config[\"claim.name\"]==\"signals_acting_orgs\" and .config[\"user.attribute\"]==\"signalstack_org_id\" and .config.multivalued==\"false\" and .config[\"access.token.claim\"]==\"true\" and .config[\"id.token.claim\"]==\"false\")] | length == 1" "$R" >/dev/null
echo "aggregator-portal Signals mappers: ok"
