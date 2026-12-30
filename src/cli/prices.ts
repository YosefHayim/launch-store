import { parseArgs } from 'node:util';

import { findApp } from '#src/apple/apps';
import { findAppPricePointId, listEqualizedAppPrices } from '#src/apple/prices';
import {
  createMoney,
  describeMoney,
  listConvertedRegionPrices,
  requireOtherRegionsPrice,
} from '#src/google-play/catalog';
import {
  loadLaunchSettings,
  requireAndroidApp,
  requireIosApp,
  type LaunchSettings,
  type Platform,
} from '#src/settings/launch-settings';
import { createStoreAccess, type StoreAccess } from '#src/store-sync/store-surface';
import { isPriceAmount } from '#src/unknown-fields';
import { parsePlatformFlag, rejectExtraWords, usageError } from '#src/cli/command-arguments';
import { type CliUi, printAgentReport } from '#src/cli/ui';

/** A price such as 0.99 with the territory (USA) on iOS or the currency (USD) on Android. */
export interface BasePrice {
  amount: string;
  priceCode: string;
}

export interface PricesCommandRequest {
  ui: CliUi;
  out?: (message: string) => void;
  settingsPath?: string | undefined;
  platform: Platform;
  basePrice: BasePrice;
  isAgentReportRequested?: boolean;
  storeAccess?: StoreAccess;
}

/** One region and what a buyer there pays, such as { region: 'GBR', price: '0.99 GBP' }. */
interface RegionPrice {
  region: string;
  price: string;
}

export function parsePricesArguments(commandArguments: string[]) {
  const { values: flags, positionals: words } = parseArgs({
    args: commandArguments,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      platform: { type: 'string' },
      json: { type: 'boolean', default: false },
    },
  });
  const [amount, priceCode] = words;

  if (amount == null || !isPriceAmount(amount) || priceCode == null) {
    throw usageError('prices needs an amount and a territory or currency, such as 0.99 USA.');
  }

  rejectExtraWords(words, 2);

  const platform = parsePlatformFlag(flags.platform);

  if (platform == null) {
    throw usageError('prices needs --platform ios or android.');
  }

  return {
    basePrice: { amount, priceCode },
    platform,
    settingsPath: flags.config,
    isAgentReportRequested: flags.json,
  };
}

/** Lists what the base price becomes in every other region. It changes nothing in the stores. */
export async function runPricesCommand(pricesCommand: PricesCommandRequest): Promise<void> {
  const settings = await loadLaunchSettings(pricesCommand.settingsPath);
  const out = pricesCommand.out ?? console.log;
  const isAgentReportRequested = pricesCommand.isAgentReportRequested == true;

  if (!isAgentReportRequested) {
    pricesCommand.ui.intro('launch prices');
  }

  const storeAccess = pricesCommand.storeAccess ?? createStoreAccess();
  let regionPrices: RegionPrice[] = [];

  switch (pricesCommand.platform) {
    case 'ios':
      regionPrices = await listAppleRegionPrices(settings, storeAccess, pricesCommand.basePrice);
      break;
    case 'android':
      regionPrices = await listPlayRegionPrices(settings, storeAccess, pricesCommand.basePrice);
      break;
  }

  if (isAgentReportRequested) {
    printAgentReport(out, 'prices', { platform: pricesCommand.platform, regionPrices });

    return;
  }

  const regionPriceLines = regionPrices.map(function describeRegionPrice(regionPrice) {
    return `${regionPrice.region}  ${regionPrice.price}`;
  });

  pricesCommand.ui.note(
    regionPriceLines.join('\n'),
    `${pricesCommand.basePrice.amount} ${pricesCommand.basePrice.priceCode}`,
  );
  pricesCommand.ui.outro('Read only. Set the price in launch.config.ts and run launch sync.');
}

/**
 * Apple's fixed price in every territory for the tier that equals the base price.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/get-v3-apppricepoints-_id_-equalizations
 */
async function listAppleRegionPrices(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
  basePrice: BasePrice,
): Promise<RegionPrice[]> {
  const iosApp = requireIosApp(settings);
  const client = await storeAccess.getAppleClient();
  const appleApp = await findApp(client, iosApp.bundleId);
  const pricePointId = await findAppPricePointId(client, appleApp.id, {
    territory: basePrice.priceCode,
    amount: basePrice.amount,
  });
  const equalizedPrices = await listEqualizedAppPrices(client, pricePointId);

  return equalizedPrices.map(function describeEqualizedPrice(equalizedPrice) {
    let price = equalizedPrice.customerPrice;

    if (equalizedPrice.currency != null) {
      price = `${equalizedPrice.customerPrice} ${equalizedPrice.currency}`;
    }

    return { region: equalizedPrice.territory, price };
  });
}

/**
 * Play's converted price in every region, then the price for regions Play adds later.
 * @see https://developers.google.com/android-publisher/api-ref/rest/v3/monetization/convertRegionPrices
 */
async function listPlayRegionPrices(
  settings: LaunchSettings,
  storeAccess: StoreAccess,
  basePrice: BasePrice,
): Promise<RegionPrice[]> {
  const androidApp = requireAndroidApp(settings);
  const client = await storeAccess.getPlaySubscriptionsClient(androidApp.packageName);
  const priceConversion = await client.monetization.convertRegionPrices({
    packageName: androidApp.packageName,
    requestBody: {
      price: createMoney({ currency: basePrice.priceCode, amount: basePrice.amount }, 'price'),
    },
  });
  const regionPrices = listConvertedRegionPrices(priceConversion.data).map(
    function describeConvertedPrice(convertedPrice) {
      return { region: convertedPrice.regionCode, price: describeMoney(convertedPrice.price) };
    },
  );
  const otherRegionsPrice = requireOtherRegionsPrice(priceConversion.data, 'price');

  regionPrices.push({
    region: 'new regions',
    price: `${describeMoney(otherRegionsPrice.usdPrice)} or ${describeMoney(otherRegionsPrice.eurPrice)}`,
  });

  return regionPrices;
}
