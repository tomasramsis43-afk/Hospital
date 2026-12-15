package com.hospital.staff.ui

import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Apps
import androidx.compose.material.icons.outlined.Bed
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.LocalHospital
import androidx.compose.material.icons.outlined.MedicalServices
import androidx.compose.material.icons.outlined.PersonSearch
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.hospital.staff.AppContainer
import com.hospital.staff.MainActivity
import com.hospital.staff.R
import com.hospital.staff.data.session.SessionState
import com.hospital.staff.domain.Access
import com.hospital.staff.ui.components.Wallpaper
import com.hospital.staff.ui.nav.Routes
import com.hospital.staff.ui.screens.alerts.AlertsScreen
import com.hospital.staff.ui.screens.appointments.AppointmentsScreen
import com.hospital.staff.ui.screens.auth.ForcedPasswordScreen
import com.hospital.staff.ui.screens.auth.LockScreen
import com.hospital.staff.ui.screens.auth.LoginScreen
import com.hospital.staff.ui.screens.auth.ServerScreen
import com.hospital.staff.ui.screens.clinic.EncounterScreen
import com.hospital.staff.ui.screens.clinic.QueueScreen
import com.hospital.staff.ui.screens.er.ErListScreen
import com.hospital.staff.ui.screens.er.ErTicketScreen
import com.hospital.staff.ui.screens.home.HomeScreen
import com.hospital.staff.ui.screens.home.MoreScreen
import com.hospital.staff.ui.screens.patients.PatientFileScreen
import com.hospital.staff.ui.screens.patients.PatientSearchScreen
import com.hospital.staff.ui.screens.referrals.ReferralsScreen
import com.hospital.staff.ui.screens.settings.SettingsScreen
import com.hospital.staff.ui.screens.surgery.SurgeriesScreen
import com.hospital.staff.ui.screens.surgery.SurgeryScreen
import com.hospital.staff.ui.screens.ward.AdmissionScreen
import com.hospital.staff.ui.screens.ward.HandoverScreen
import com.hospital.staff.ui.screens.ward.WardScreen
import kotlinx.coroutines.launch

/** The signed-in account's access, available to every screen. */
val LocalAccess = staticCompositionLocalOf<Access> { error("no access") }

@Composable
fun HospitalRoot(app: AppContainer, locked: Boolean, onUnlocked: () -> Unit, activity: MainActivity) {
    val state by app.session.state.collectAsStateWithLifecycle()
    var changingServer by rememberSaveable { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    when (val s = state) {
        SessionState.NoServer -> ServerScreen()
        is SessionState.SignedOut ->
            if (changingServer) ServerScreen(onDone = { changingServer = false }, onCancel = { changingServer = false })
            else LoginScreen(s.reason, onChangeServer = { changingServer = true })
        is SessionState.SignedIn -> when {
            s.user.mustChangePassword -> ForcedPasswordScreen()
            locked -> LockScreen(activity, s.user.fullName, onUnlocked, onSignOut = { scope.launch { app.auth.logout(); onUnlocked() } })
            else -> SignedInApp(app, activity)
        }
    }
}

private data class Tab(val route: String, val label: Int, val icon: ImageVector)

/** Bottom tabs for this account: at most five, the department it works in first. */
private fun tabsFor(a: Access): List<Tab> {
    val list = mutableListOf(Tab(Routes.HOME, R.string.tab_home, Icons.Outlined.Home))
    if (a.clinic) list += Tab(Routes.CLINIC, R.string.tab_clinic, Icons.Outlined.MedicalServices)
    if (a.ward) list += Tab(Routes.WARD, R.string.tab_ward, Icons.Outlined.Bed)
    if (a.er && !(a.clinic && a.ward)) list += Tab(Routes.ER, R.string.tab_er, Icons.Outlined.LocalHospital)
    if (a.patients) list += Tab(Routes.PATIENTS, R.string.tab_patients, Icons.Outlined.PersonSearch)
    list += Tab(Routes.MORE, R.string.tab_more, Icons.Outlined.Apps)
    return list.take(5)
}

@Composable
private fun SignedInApp(app: AppContainer, activity: MainActivity) {
    val user = (app.session.state.collectAsStateWithLifecycle().value as? SessionState.SignedIn)?.user ?: return
    var disabled by remember { mutableStateOf(emptySet<String>()) }
    LaunchedEffect(user.id) {
        // Fresh permissions and contracted departments each time the app opens.
        app.auth.refreshUser()
        app.clinical.modules(force = true).onSuccess { disabled = it.disabledModules.toSet() }
    }
    val access = remember(user, disabled) { Access(user, disabled) }
    val nav = rememberNavController()
    val snackbar = remember { SnackbarHostState() }
    val tabs = remember(access) { tabsFor(access) }

    CompositionLocalProvider(LocalAccess provides access, LocalSnackbar provides snackbar) {
        val backStack by nav.currentBackStackEntryAsState()
        val current = backStack?.destination?.route
        // A tapped notification opens its screen once, after the NavHost (composed inside the
        // Scaffold, so later than this) has its graph: the first back stack entry says so.
        val ready = backStack != null
        LaunchedEffect(activity.pendingRoute, ready) {
            val route = activity.pendingRoute
            if (ready && route != null) {
                activity.pendingRoute = null
                runCatching { nav.navigate(route) }
            }
        }
        Wallpaper {
            Scaffold(
                containerColor = androidx.compose.ui.graphics.Color.Transparent,
                snackbarHost = { SnackbarHost(snackbar) },
                bottomBar = {
                    if (tabs.any { it.route == current }) NavigationBar(containerColor = com.hospital.staff.ui.theme.Hc.colors.glass) {
                        tabs.forEach { tab ->
                            NavigationBarItem(
                                selected = current == tab.route,
                                onClick = { nav.switchTab(tab.route) },
                                icon = { Icon(tab.icon, null) },
                                label = { Text(stringResource(tab.label), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                colors = NavigationBarItemDefaults.colors(
                                    selectedIconColor = com.hospital.staff.ui.theme.Hc.colors.accent,
                                    selectedTextColor = com.hospital.staff.ui.theme.Hc.colors.accent,
                                    indicatorColor = com.hospital.staff.ui.theme.Hc.colors.accent.copy(alpha = 0.14f),
                                    unselectedIconColor = com.hospital.staff.ui.theme.Hc.colors.textSecondary,
                                    unselectedTextColor = com.hospital.staff.ui.theme.Hc.colors.textSecondary
                                )
                            )
                        }
                    }
                }
            ) { padding ->
                AppNavHost(nav, Modifier.padding(padding))
            }
        }
    }
}

private fun NavHostController.switchTab(route: String) = navigate(route) {
    popUpTo(graph.findStartDestination().id) { saveState = true }
    launchSingleTop = true
    restoreState = true
}

@Composable
private fun AppNavHost(nav: NavHostController, modifier: Modifier) {
    val back: () -> Unit = { nav.popBackStack() }
    val go: (String) -> Unit = { nav.navigate(it) }
    NavHost(nav, startDestination = Routes.HOME, modifier = modifier) {
        composable(Routes.HOME) { HomeScreen(go) }
        composable(Routes.CLINIC) { QueueScreen(go) }
        composable(Routes.WARD) { WardScreen(go) }
        composable(Routes.ER) { ErListScreen(go, onBack = null) }
        composable(Routes.PATIENTS) { PatientSearchScreen(go) }
        composable(Routes.MORE) { MoreScreen(go) }
        composable(Routes.REFERRALS) { ReferralsScreen(go, back) }
        composable(Routes.APPOINTMENTS) { AppointmentsScreen(go, back) }
        composable(Routes.SURGERIES) { SurgeriesScreen(go, back) }
        composable(Routes.ALERTS) { AlertsScreen(go, back) }
        composable(Routes.SETTINGS) { SettingsScreen(back) }
        composable(Routes.HANDOVER) { HandoverScreen(back) }
        composable(Routes.ER_LIST) { ErListScreen(go, onBack = back) }
        composable(Routes.ENCOUNTER, listOf(navArgument("visitId") { type = NavType.LongType })) {
            EncounterScreen(it.arguments!!.getLong("visitId"), go, back)
        }
        composable(Routes.PATIENT, listOf(navArgument("patientId") { type = NavType.LongType })) {
            PatientFileScreen(it.arguments!!.getLong("patientId"), go, back)
        }
        composable(Routes.ADMISSION, listOf(navArgument("admissionId") { type = NavType.LongType })) {
            AdmissionScreen(it.arguments!!.getLong("admissionId"), go, back)
        }
        composable(Routes.ER_TICKET, listOf(navArgument("ticketId") { type = NavType.LongType })) {
            ErTicketScreen(it.arguments!!.getLong("ticketId"), go, back)
        }
        composable(Routes.SURGERY, listOf(navArgument("surgeryId") { type = NavType.LongType })) {
            SurgeryScreen(it.arguments!!.getLong("surgeryId"), back)
        }
    }
}
