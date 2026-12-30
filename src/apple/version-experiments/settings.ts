import { requireFields, requireKnownFields, requireString } from '#src/unknown-fields';

const APPLE_EXPERIMENTS_LABEL = 'ios.experiments';

const EXPERIMENT_FIELDS = ['trafficProportion', 'started', 'treatments'] as const;

const TREATMENT_FIELDS = ['appIconName'] as const;

/** One treatment: a different version of the product page, with an optional alternate app icon. */
export interface AppleExperimentTreatment {
  appIconName?: string;
}

/** Each treatment keyed by its name. */
export type AppleExperimentTreatments = Record<string, AppleExperimentTreatment>;

export interface AppleExperiment {
  /** The percent of App Store visitors who see a treatment instead of the original page. */
  trafficProportion: number;
  /** true starts the test once App Review accepts it. */
  started?: boolean;
  treatments: AppleExperimentTreatments;
}

/** Each product page test keyed by its name. */
export type AppleExperiments = Record<string, AppleExperiment>;

export function parseAppleExperiments(candidate: unknown): AppleExperiments | undefined {
  if (candidate == null) {
    return undefined;
  }

  const fields = requireFields(candidate, APPLE_EXPERIMENTS_LABEL);
  const experiments: AppleExperiments = {};

  for (const [experimentName, experimentCandidate] of Object.entries(fields)) {
    experiments[experimentName] = parseExperiment(
      experimentCandidate,
      `${APPLE_EXPERIMENTS_LABEL}.${experimentName}`,
    );
  }

  return experiments;
}

function parseExperiment(candidate: unknown, label: string): AppleExperiment {
  const fields = requireKnownFields(candidate, EXPERIMENT_FIELDS, label);
  const trafficProportion = fields['trafficProportion'];
  const isPercent =
    typeof trafficProportion == 'number' &&
    Number.isInteger(trafficProportion) &&
    trafficProportion >= 1 &&
    trafficProportion <= 100;

  if (!isPercent) {
    throw new Error(`${label}.trafficProportion must be a whole number from 1 to 100.`);
  }

  const experiment: AppleExperiment = {
    trafficProportion,
    treatments: parseTreatments(fields['treatments'], `${label}.treatments`),
  };
  const plannedStarted = fields['started'];

  if (plannedStarted != null) {
    if (typeof plannedStarted != 'boolean') {
      throw new Error(`${label}.started must be true or false.`);
    }

    experiment.started = plannedStarted;
  }

  return experiment;
}

function parseTreatments(candidate: unknown, label: string): AppleExperimentTreatments {
  const fields = requireFields(candidate, label);
  const treatments: AppleExperimentTreatments = {};

  for (const [treatmentName, treatmentCandidate] of Object.entries(fields)) {
    const treatmentLabel = `${label}.${treatmentName}`;
    const treatmentFields = requireKnownFields(
      treatmentCandidate,
      TREATMENT_FIELDS,
      treatmentLabel,
    );
    const treatment: AppleExperimentTreatment = {};

    if (treatmentFields['appIconName'] != null) {
      treatment.appIconName = requireString(
        treatmentFields,
        'appIconName',
        `${treatmentLabel}.appIconName`,
      );
    }

    treatments[treatmentName] = treatment;
  }

  if (Object.keys(treatments).length == 0) {
    throw new Error(`${label} must have at least one treatment.`);
  }

  return treatments;
}
