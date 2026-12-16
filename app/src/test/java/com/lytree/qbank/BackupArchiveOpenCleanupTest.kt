import com.lytree.qbank.data.backup.BackupArchive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BackupArchiveOpenCleanupTest {

    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun `failed validation removes partially extracted temporary directory`() {
        val zip = temp.newFile("bad.zip").apply { writeBytes(byteArrayOf(1, 2, 3, 4)) }
        val dest = temp.newFolder("restore-work")
        dest.resolve("partial").apply { writeBytes(byteArrayOf(1)) }

        assertThrows(BackupArchive.BackupException::class.java) {
            BackupArchive.open(zip, dest)
        }
        assertFalse(dest.exists())
    }
}
