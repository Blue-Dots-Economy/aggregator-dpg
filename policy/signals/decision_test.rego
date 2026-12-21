package signals_test

import data.signals
import rego.v1

# The built-in roles as the API publishes them (edgeCatalogue). A unit test in
# apps/api (services/signals-bundle/__tests__/index.test.ts) fails when test_roles.json drifts from them.
catalogue(mode) := {"mode": mode, "revision": "r1", "roles": data.signals_test_roles}

decide(roles, capability) := got if {
	got := signals.decision with input as {"roles": roles, "capability": capability}
		with data.catalogue as catalogue("enforce")
}

test_roles_present if count(data.signals_test_roles) == 6

# Each role allows every permission it holds.
test_each_role_allows_its_permissions if {
	every key, role in data.signals_test_roles {
		every p in role.permissions {
			got := decide([key], p)
			got == {"allow": true, "reasons": [], "mode": "enforce"}
		}
	}
}

test_coordinator_cannot_manage_org if {
	got := decide(["coordinator"], "org.manage")
	got == {"allow": false, "reasons": ["not_held"], "mode": "enforce"}
}

test_data_export_alone_cannot_view if {
	got := decide(["data_export"], "profiles.view")
	got.allow == false
}

test_pii_access_alone_cannot_onboard if {
	got := decide(["pii_access"], "profiles.onboard")
	got.allow == false
}

test_org_onboarder_cannot_verify if {
	got := decide(["org_onboarder"], "profiles.verify")
	got.allow == false
}

test_org_admin_cannot_verify if {
	got := decide(["org_admin"], "profiles.verify")
	got.allow == false
}

test_network_admin_cannot_view_pii if {
	got := decide(["network_admin"], "profiles.view_pii")
	got.allow == false
}

# Permissions of several roles add up.
test_roles_union if {
	got := decide(["data_export", "org_onboarder"], "profiles.move")
	got.allow == true
}

test_unknown_role_adds_nothing if {
	got := decide(["no_such_role"], "profiles.view")
	got == {"allow": false, "reasons": ["not_held"], "mode": "enforce"}
}

test_unknown_role_beside_known_role if {
	got := decide(["no_such_role", "coordinator"], "profiles.view")
	got.allow == true
}

test_no_roles_denies if {
	got := decide([], "profiles.view")
	got.allow == false
}

test_missing_roles_denies if {
	got := signals.decision with input as {"capability": "profiles.view"}
		with data.catalogue as catalogue("enforce")
	got.allow == false
}

test_missing_capability_denies if {
	got := signals.decision with input as {"roles": ["coordinator"]}
		with data.catalogue as catalogue("enforce")
	got.allow == false
}

test_missing_catalogue_denies if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "profiles.view"}
	got == {"allow": false, "reasons": ["catalogue_missing"], "mode": "enforce"}
}

test_catalogue_without_roles_denies if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "profiles.view"}
		with data.catalogue as {"mode": "log"}
	got.allow == false
	got.reasons == ["catalogue_missing"]
}

test_mode_log if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "org.manage"}
		with data.catalogue as catalogue("log")
	got == {"allow": false, "reasons": ["not_held"], "mode": "log"}
}

test_mode_enforce if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "profiles.view"}
		with data.catalogue as catalogue("enforce")
	got.mode == "enforce"
}

test_unknown_mode_enforces if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "profiles.view"}
		with data.catalogue as catalogue("off")
	got.mode == "enforce"
}

test_absent_mode_enforces if {
	got := signals.decision with input as {"roles": ["coordinator"], "capability": "profiles.view"}
		with data.catalogue as {"roles": data.signals_test_roles}
	got.mode == "enforce"
}
