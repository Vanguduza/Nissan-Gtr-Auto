package co.zw.nissangtr.customer.catalog

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import co.zw.nissangtr.customer.rpc.SelectedFitmentVehicle
import co.zw.nissangtr.customer.rpc.StorefrontCarouselSlide
import co.zw.nissangtr.customer.rpc.VehicleMasterRow
import co.zw.nissangtr.customer.visual.GenericNissanSilhouette
import co.zw.nissangtr.customer.visual.GtrPremiumColors
import co.zw.nissangtr.customer.visual.PremiumEmptyState
import co.zw.nissangtr.customer.visual.PremiumScreenHeader
import co.zw.nissangtr.customer.visual.PremiumSectionHeader
import co.zw.nissangtr.customer.visual.ProductImageStorage
import co.zw.nissangtr.customer.visual.VehicleArtworkImage
import co.zw.nissangtr.customer.visual.vehicle.VehicleArtworkResolver
import co.zw.nissangtr.ui.shop.ShopRemoteImage

internal data class ShopModelEntry(
    val displayName: String,
    val rawModelName: String,
    val sampleChassis: String,
    val yearStart: Int?,
    val yearEnd: Int?,
    val variantCount: Int,
    val searchTokens: List<String>,
) {
    val yearLabel: String?
        get() = when {
            yearStart != null && yearEnd != null && yearStart != yearEnd -> "$yearStart–$yearEnd"
            yearStart != null -> "$yearStart"
            yearEnd != null -> "$yearEnd"
            else -> null
        }

    fun artworkPath(): String? =
        VehicleArtworkResolver.resolve(
            SelectedFitmentVehicle(make = "Nissan", model = displayName, generation = sampleChassis, engine = null),
        )?.assetPath
}

private fun isGtrFamily(name: String): Boolean {
    val norm = name.trim().lowercase().replace(Regex("[^a-z0-9]+"), "")
    return norm == "gtr" || norm == "nissangtr" || norm.startsWith("gtrr3") || norm.startsWith("nissangtrr3")
}

internal fun buildShopByModels(rows: List<VehicleMasterRow>, excludeGtr: Boolean): List<ShopModelEntry> {
    if (rows.isEmpty()) return emptyList()
    return rows.groupBy {
        it.modelVariant.trim().replace(Regex("^Nissan\\s+", RegexOption.IGNORE_CASE), "").trim()
    }.entries.mapNotNull { (clean, group) ->
        if (clean.isEmpty()) return@mapNotNull null
        if (excludeGtr && isGtrFamily(clean)) return@mapNotNull null
        val years = group.mapNotNull { it.productionYear }
        val chassis = group.map { it.chassisCode.trim() }.filter { it.isNotEmpty() }.distinct()
        val engines = group.mapNotNull { it.engineCode?.trim()?.takeIf(String::isNotEmpty) }.distinct()
        ShopModelEntry(
            displayName = clean,
            rawModelName = group.first().modelVariant.trim(),
            sampleChassis = chassis.firstOrNull().orEmpty(),
            yearStart = years.minOrNull(),
            yearEnd = years.maxOrNull(),
            variantCount = group.size,
            searchTokens = (chassis + engines).distinct(),
        )
    }.sortedBy { it.displayName.uppercase() }
}

private enum class ModelYearEra(val label: String, val range: IntRange?) {
    All("All years", null),
    Y2020s("2020s", 2020..2029),
    Y2010s("2010s", 2010..2019),
    Y2000s("2000s", 2000..2009),
    Y1990s("1990s", 1990..1999),
    Classic("Classic", 1950..1989),
}

private fun modelMatchesEra(model: ShopModelEntry, era: ModelYearEra): Boolean {
    val range = era.range ?: return true
    val start = model.yearStart ?: model.yearEnd ?: return false
    val end = model.yearEnd ?: model.yearStart ?: return false
    return start <= range.last && end >= range.first
}

/** Home horizontal rail showcasing enlarged Nissan model hero cards (excluding GT-R). */
@Composable
internal fun ShopByModelRail(
    models: List<ShopModelEntry>,
    onSelectModel: (String) -> Unit,
    onSeeAllModels: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (models.isEmpty()) return
    Column(modifier) {
        PremiumSectionHeader(
            title = "Shop by Nissan model",
            action = "All models",
            onAction = onSeeAllModels,
        )
        Spacer(Modifier.height(10.dp))
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(models, key = { it.displayName }) { model ->
                ModelHeroCard(
                    model = model,
                    onClick = { onSelectModel(model.rawModelName) },
                )
            }
        }
    }
}

@Composable
internal fun ModelHeroCard(
    model: ShopModelEntry,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val asset = remember(model.displayName, model.sampleChassis) { model.artworkPath() }
    Card(
        modifier = modifier
            .width(148.dp)
            .clickable(onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.SurfaceRaised),
        shape = RoundedCornerShape(12.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, GtrPremiumColors.Border),
    ) {
        Column(Modifier.padding(10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                Modifier
                    .width(128.dp)
                    .height(78.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(GtrPremiumColors.SurfaceSoft),
                contentAlignment = Alignment.Center,
            ) {
                if (asset != null) {
                    VehicleArtworkImage(
                        assetPath = asset,
                        contentDescription = model.displayName,
                        modifier = Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                        fallback = { GenericNissanSilhouette(Modifier.width(96.dp).height(48.dp)) },
                    )
                } else {
                    GenericNissanSilhouette(Modifier.width(96.dp).height(48.dp))
                }
            }
            Spacer(Modifier.height(8.dp))
            Text(
                model.displayName,
                color = GtrPremiumColors.TextPrimary,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            model.yearLabel?.let {
                Text(
                    it,
                    color = GtrPremiumColors.TextSecondary,
                    style = MaterialTheme.typography.labelSmall,
                    maxLines = 1,
                )
            }
        }
    }
}

/** Horizontal featured carousel loaded from `list_storefront_home_carousel`. */
@Composable
internal fun StorefrontCarouselRail(
    slides: List<StorefrontCarouselSlide>,
    onOpenSlide: (StorefrontCarouselSlide) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (slides.isEmpty()) return
    Column(modifier) {
        PremiumSectionHeader(title = "Featured")
        Spacer(Modifier.height(10.dp))
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(slides, key = { it.stockItemId }) { slide ->
                Card(
                    modifier = Modifier
                        .width(268.dp)
                        .clickable { onOpenSlide(slide) },
                    colors = CardDefaults.cardColors(containerColor = GtrPremiumColors.SurfaceRaised),
                    shape = RoundedCornerShape(14.dp),
                    border = androidx.compose.foundation.BorderStroke(1.dp, GtrPremiumColors.Border),
                ) {
                    Row(
                        Modifier.fillMaxWidth().padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        val slideImageUrl = ProductImageStorage.publicUrl(slide.imagePath)
                        Box(
                            Modifier
                                .width(92.dp)
                                .height(84.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (!slideImageUrl.isNullOrBlank()) Color.White else GtrPremiumColors.SurfaceSoft),
                            contentAlignment = Alignment.Center,
                        ) {
                            ShopRemoteImage(
                                url = slideImageUrl,
                                contentDescription = slide.name,
                                modifier = Modifier.fillMaxSize().padding(4.dp),
                                contentScale = ContentScale.Fit,
                                placeholderLabel = null,
                            )
                        }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                slide.name,
                                color = GtrPremiumColors.TextPrimary,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            slide.caption?.let {
                                Text(
                                    it,
                                    color = GtrPremiumColors.TextSecondary,
                                    style = MaterialTheme.typography.bodySmall,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            slide.usd?.let {
                                Text(
                                    "USD %.2f".format(it),
                                    color = GtrPremiumColors.TextPrimary,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** MegaZip-style All Nissan Models directory (includes every model in the catalog). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AllModelsScreen(
    vehicleRows: List<VehicleMasterRow>,
    onBack: () -> Unit,
    onSelectModel: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val allModels = remember(vehicleRows) { buildShopByModels(vehicleRows, excludeGtr = false) }
    var search by rememberSaveable { mutableStateOf("") }
    var eraName by rememberSaveable { mutableStateOf(ModelYearEra.All.name) }
    val selectedEra = ModelYearEra.entries.firstOrNull { it.name == eraName } ?: ModelYearEra.All
    val filtered = remember(allModels, search, selectedEra) {
        val needle = search.trim().lowercase()
        allModels.filter { m ->
            val matchesQuery = needle.isEmpty() ||
                m.displayName.lowercase().contains(needle) ||
                m.searchTokens.any { it.lowercase().contains(needle) }
            matchesQuery && modelMatchesEra(m, selectedEra)
        }
    }
    val grouped = remember(filtered) {
        filtered.groupBy { m ->
            val ch = m.displayName.firstOrNull()?.uppercaseChar() ?: '#'
            if (ch.isLetterOrDigit()) ch.toString() else "#"
        }.toSortedMap()
    }

    Column(
        modifier
            .fillMaxSize()
            .background(GtrPremiumColors.Background),
    ) {
        PremiumScreenHeader(
            title = "All Nissan models",
            subtitle = "${allModels.size} models",
            onBack = onBack,
        )
        LazyColumn(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                OutlinedTextField(
                    value = search,
                    onValueChange = { search = it },
                    label = { Text("Search model, chassis or engine") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            item {
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    ModelYearEra.entries.forEach { era ->
                        FilterChip(
                            selected = selectedEra == era,
                            onClick = { eraName = era.name },
                            label = { Text(era.label) },
                        )
                    }
                }
            }
            if (filtered.isEmpty()) {
                item {
                    PremiumEmptyState(
                        title = "No matching models",
                        body = "Try a different model name, chassis code or year range.",
                    )
                }
            } else {
                grouped.forEach { (letter, models) ->
                    item(key = "bucket-$letter") {
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                letter,
                                color = GtrPremiumColors.TextSecondary,
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.Bold,
                            )
                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                models.forEach { model ->
                                    ModelHeroCard(
                                        model = model,
                                        onClick = { onSelectModel(model.rawModelName) },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
