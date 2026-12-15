package com.hospital.staff.domain

import com.hospital.staff.data.model.User

/**
 * What this account may see and do, from its permissions (packages/shared/roles.js) and the
 * departments the hospital has contracted. The server enforces the same rules on every call;
 * this only keeps the app from offering what would be refused.
 */
data class Access(val user: User, val disabledModules: Set<String> = emptySet()) {
    private fun can(vararg p: String) = p.any { it in user.permissions }
    private fun module(code: String) = code !in disabledModules
    private fun role(vararg r: String) = r.any { it in user.roles }

    val isDoctor get() = role("doctor", "medical_director")
    val isNurse get() = role("nurse")

    val clinic get() = module("clinics") && can("emr:write") && can("visit:read")
    val ward get() = module("inpatient") && can("bed:read", "admission:read")
    val er get() = module("er") && can("er:read")
    val surgery get() = module("or") && can("surgery:read")
    val appointments get() = can("appointment:read")
    val referrals get() = module("clinics") && can("emr:read")
    val patients get() = can("patient:read")
    val labAlerts get() = module("lab") && can("emr:read", "lab:result")

    val emrRead get() = can("emr:read")
    val emrWrite get() = can("emr:write")
    val orders get() = can("order:create")
    val prescribe get() = can("rx:prescribe")
    val rxRead get() = can("rx:read", "rx:prescribe", "mar:administer")
    val administer get() = can("mar:administer")
    val nursingRead get() = can("nursing:read")
    val nursingWrite get() = can("nursing:write")
    val recordVitals get() = can("emr:write", "nursing:write")
    val bedManage get() = can("bed:manage")
    val discharge get() = can("admission:discharge")
    val triage get() = can("er:triage")
    val erManage get() = can("er:manage")
    val checklist get() = can("surgery:checklist")
}
