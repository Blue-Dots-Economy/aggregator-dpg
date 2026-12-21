# Permission decisions for Signals-DPG on a forwarded coordinator token.
#
# Query: POST /v1/data/signals/decision with
#   {"input": {"roles": [<role key>, ...], "capability": "<permission>"}}
# Answer: {"allow": bool, "reasons": [string], "mode": "log" | "enforce"}.
#
# Served to Signals' OPA sidecar in the bundle GET
# /v1/opa/bundles/signals.tar.gz, beside rbac.rego, data.catalogue (the
# role catalogue the API publishes to its own edge) and data.org_tree.
#
# The roles' permissions come from data.catalogue; data.rbac.decision then
# decides for an active actor holding them in an aggregator org (Signals sends
# roles of aggregator orgs only). An unknown role adds nothing. With no
# catalogue loaded every request is refused.
#
# The org type is fixed to aggregator because Signals admits a forwarded caller
# only for an aggregator org (any other is 403 ACTING_ORG_TYPE_NOT_ALLOWED), so
# rbac's rule that refuses profiles.view_pii through the root org cannot apply.
# If Signals ever forwards for another org type, the input must carry the org
# type and rbac_input must pass it on.
package signals

import rego.v1

catalogue_loaded if is_object(data.catalogue.roles)

# The permissions of every role in input.roles, as one set.
permissions contains p if {
	some r in input.roles
	some p in data.catalogue.roles[r].permissions
}

rbac_input := {
	"actor": {"active": true, "permissions": sort(permissions)},
	"org": {"orgType": "aggregator"},
	"capability": object.get(input, "capability", ""),
}

# The catalogue's mode; anything other than "log" enforces.
default mode := "enforce"

mode := "log" if data.catalogue.mode == "log"

decision := {"allow": false, "reasons": ["catalogue_missing"], "mode": mode} if not catalogue_loaded

decision := {"allow": d.allow, "reasons": d.reasons, "mode": mode} if {
	catalogue_loaded
	d := data.rbac.decision with input as rbac_input
}
