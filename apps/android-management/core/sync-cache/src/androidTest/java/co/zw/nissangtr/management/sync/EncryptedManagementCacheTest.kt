package co.zw.nissangtr.management.sync

import androidx.sqlite.execSQL
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.powersync.encryption.AndroidEncryptedDatabaseFactory
import com.powersync.encryption.Key
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class EncryptedManagementCacheTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext

    @Test fun nativeEncryptedFileRejectsWrongKeyAndReopensWithCorrectKey() {
        val file = File(context.noBackupFilesDir, "sync-test-" + UUID.randomUUID() + ".db")
        val correct = UUID.randomUUID().toString() + UUID.randomUUID()
        val marker = "synthetic-read-cache-" + UUID.randomUUID()
        fun factory(key: String) = AndroidEncryptedDatabaseFactory(context, Key.Passphrase(key))
        try {
            factory(correct).openConnection(file.path, 6).use { connection ->
                connection.execSQL("CREATE TABLE fixture(value TEXT)")
                connection.prepare("INSERT INTO fixture VALUES (?)").use {
                    it.bindText(1, marker)
                    it.step()
                }
            }
            assertTrue(file.length() > 0)
            val bytes = file.readBytes()
            assertFalse(bytes.toString(Charsets.ISO_8859_1).contains(marker))
            assertFalse(bytes.toString(Charsets.ISO_8859_1).startsWith("SQLite format 3"))
            val rejected = runCatching {
                factory("wrong-" + UUID.randomUUID()).openConnection(file.path, 1).use { connection ->
                    connection.prepare("SELECT value FROM fixture").use { it.step() }
                }
            }.isFailure
            assertTrue("Wrong key must fail", rejected)
            factory(correct).openConnection(file.path, 1).use { connection ->
                connection.prepare("SELECT value FROM fixture").use {
                    assertTrue(it.step())
                    assertEquals(marker, it.getText(0))
                }
            }
        } finally {
            for (suffix in listOf("", "-wal", "-shm", "-journal")) File(file.path + suffix).delete()
        }
    }

    @Test fun actualPowerSyncCacheOpensAllTwentyViewsAndDestroysSessionFiles() = runBlocking {
        val root = File(context.noBackupFilesDir, "management-sync-read-cache")
        val before = root.list()?.toSet().orEmpty()
        val cache = EncryptedManagementCache.create(context)
        try {
            assertEquals(20, ManagementSyncSchema.streams.size)
            for (table in ManagementSyncSchema.schema.tables) assertEquals(0L, cache.readCount(table.name))
            val created = root.list()?.toSet().orEmpty() - before
            assertEquals(1, created.size)
            assertTrue(File(File(root, created.single()), "read-cache.db").isFile)
            assertTrue(runCatching { cache.readCount("auth_users") }.isFailure)
        } finally {
            cache.destroy()
        }
        assertEquals(before, root.list()?.toSet().orEmpty())
        assertTrue(runCatching { cache.readCount("stock_levels") }.isFailure)
        cache.destroy()
    }
}
