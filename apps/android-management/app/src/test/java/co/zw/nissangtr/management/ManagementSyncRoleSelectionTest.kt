package co.zw.nissangtr.management

import org.junit.Assert.*
import org.junit.Test

class ManagementSyncRoleSelectionTest {
    @Test fun onlyQualifiedManagementRolesAreSelected() {
        assertNull(selectManagementSyncRole(emptyList()))
        assertNull(selectManagementSyncRole(listOf("customer", "driver", "hr")))
        for (role in listOf("admin","sales","warehouse","finance","dispatcher")) {
            assertEquals(role, selectManagementSyncRole(listOf(role)))
        }
    }

    @Test fun multiRoleSessionsUseNarrowerAssignedSubscription() {
        assertEquals("sales", selectManagementSyncRole(listOf("admin"," SALES ")))
        assertEquals("dispatcher", selectManagementSyncRole(listOf("warehouse","admin","dispatcher")))
        assertEquals("finance", selectManagementSyncRole(listOf("sales","finance")))
    }
}
