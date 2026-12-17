package co.zw.nissangtr.customer.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import co.zw.nissangtr.customer.rpc.RpcClient
import co.zw.nissangtr.customer.rpc.SharedCustomerQuotation
import co.zw.nissangtr.customer.visual.GtrPremiumColors
import co.zw.nissangtr.customer.visual.PremiumMessageBanner
import co.zw.nissangtr.customer.visual.PremiumMessageKind
import co.zw.nissangtr.customer.visual.PremiumScreenHeader
import co.zw.nissangtr.customer.visual.PremiumSecondaryButton
import co.zw.nissangtr.customer.visual.PremiumSurfaceCard
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun QuotationsScreen(rpc: RpcClient, signedIn: Boolean, accountKey: String?, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var quotes by remember(rpc, accountKey) { mutableStateOf<List<SharedCustomerQuotation>?>(null) }
    var refresh by remember(rpc, accountKey) { mutableIntStateOf(0) }
    var inFlight by remember(rpc, accountKey) { mutableStateOf(false) }
    var error by remember(rpc, accountKey) { mutableStateOf<String?>(null) }
    var saved by remember(rpc, accountKey) { mutableStateOf(false) }
    var pendingPdf by remember(rpc, accountKey, signedIn) { mutableStateOf<ByteArray?>(null) }

    val savePdf = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { uri ->
        val bytes = pendingPdf
        pendingPdf = null
        if (uri != null && bytes != null && signedIn) {
            scope.launch {
                inFlight = true
                try {
                    withContext(Dispatchers.IO) {
                        val stream = context.contentResolver.openOutputStream(uri)
                            ?: throw IllegalStateException("Could not open document")
                        stream.use { it.write(bytes) }
                    }
                    saved = true
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    error = "The PDF could not be saved."
                } finally {
                    inFlight = false
                }
            }
        }
    }

    LaunchedEffect(rpc, accountKey, signedIn, refresh) {
        quotes = null
        error = null
        if (signedIn) {
            try {
                quotes = rpc.listSharedQuotations()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                error = "Quotations are unavailable. Refresh to try again."
            }
        }
    }

    Column(Modifier.fillMaxSize().background(GtrPremiumColors.Background)) {
        PremiumScreenHeader(title = "Quotations", subtitle = "Shared by the parts counter", onBack = onBack)
        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!signedIn) {
                item { Text("Sign in to see quotations shared with your account.") }
                return@LazyColumn
            }
            item {
                PremiumSecondaryButton(text = "Refresh quotations", onClick = { refresh++ }, enabled = !inFlight && pendingPdf == null)
            }
            error?.let { message -> item { PremiumMessageBanner(message, PremiumMessageKind.Error) } }
            if (saved) item { PremiumMessageBanner("Quotation PDF saved.", PremiumMessageKind.Success) }
            val visibleQuotes = quotes
            if (visibleQuotes == null && error == null) item { Text("Loading quotations…") }
            if (visibleQuotes != null && visibleQuotes.isEmpty()) item { Text("The parts counter has yet to share a quotation with your account.") }
            items(visibleQuotes.orEmpty(), key = { it.id }) { quote ->
                PremiumSurfaceCard {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(quote.number, style = MaterialTheme.typography.titleMedium)
                        Text("${quote.currency} ${quote.total} · ${quote.status}")
                        quote.validUntil?.let { Text("Valid through $it") }
                        PremiumSecondaryButton(
                            text = "Save PDF",
                            enabled = !inFlight && pendingPdf == null,
                            onClick = {
                                scope.launch {
                                    inFlight = true
                                    error = null
                                    saved = false
                                    try {
                                        pendingPdf = rpc.downloadSharedQuotation(quote.id)
                                        savePdf.launch("gtr-quotation-${quote.id}.pdf")
                                    } catch (e: CancellationException) {
                                        throw e
                                    } catch (_: Exception) {
                                        pendingPdf = null
                                        error = "This PDF is unavailable. Refresh to check access."
                                    } finally {
                                        inFlight = false
                                    }
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}
