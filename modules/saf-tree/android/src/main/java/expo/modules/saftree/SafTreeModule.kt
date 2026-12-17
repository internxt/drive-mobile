package expo.modules.saftree

import android.net.Uri
import android.provider.DocumentsContract
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val MODULE_NAME = "SafTree"
private const val FUNCTION_LIST_CHILDREN = "listChildren"
private const val KEY_URI = "uri"
private const val KEY_NAME = "name"
private const val KEY_IS_DIRECTORY = "isDirectory"
private const val KEY_SIZE = "size"

private val CHILD_COLUMNS = arrayOf(
  DocumentsContract.Document.COLUMN_DOCUMENT_ID,
  DocumentsContract.Document.COLUMN_DISPLAY_NAME,
  DocumentsContract.Document.COLUMN_MIME_TYPE,
  DocumentsContract.Document.COLUMN_SIZE
)

class SafTreeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name(MODULE_NAME)

    AsyncFunction(FUNCTION_LIST_CHILDREN) Coroutine { treeUri: String, folderUri: String ->
      withContext(Dispatchers.IO) {
        listChildren(treeUri, folderUri)
      }
    }
  }

  private fun listChildren(treeUri: String, folderUri: String): List<Map<String, Any?>> {
    val context = appContext.reactContext
      ?: throw IllegalStateException("React context is not available")
    val tree = Uri.parse(treeUri)
    val folder = Uri.parse(folderUri)
    val parentDocumentId = try {
      DocumentsContract.getDocumentId(folder)
    } catch (_: IllegalArgumentException) {
      DocumentsContract.getTreeDocumentId(folder)
    }
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentDocumentId)

    val cursor = context.contentResolver.query(childrenUri, CHILD_COLUMNS, null, null, null)
      ?: throw IllegalStateException("Could not list the children of $folderUri")

    cursor.use {
      val idIndex = it.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
      val nameIndex = it.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
      val mimeIndex = it.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
      val sizeIndex = it.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_SIZE)
      val children = ArrayList<Map<String, Any?>>(it.count)

      while (it.moveToNext()) {
        val childDocumentId = it.getString(idIndex)
        children.add(
          mapOf(
            KEY_URI to DocumentsContract.buildDocumentUriUsingTree(tree, childDocumentId).toString(),
            KEY_NAME to it.getString(nameIndex),
            KEY_IS_DIRECTORY to (it.getString(mimeIndex) == DocumentsContract.Document.MIME_TYPE_DIR),
            KEY_SIZE to if (it.isNull(sizeIndex)) null else it.getLong(sizeIndex)
          )
        )
      }
      return children
    }
  }
}
