import { pickFields, parseDocument, requireFields, pickString } from '#src/unknown-fields';

export interface AppleDocument {
  data?: unknown;
  included?: unknown;
  errors?: unknown;
  links?: unknown;
}

export interface AppleResource {
  id: string;
  attributes: Record<string, unknown> | null;
}

export function pickResources(document: AppleDocument): AppleResource[] {
  const listed = document.data;

  if (!Array.isArray(listed)) {
    return [];
  }

  return listed.map(parseResource);
}

/** @see https://jsonapi.org/format/#crud-creating-responses-201 */
export function pickCreatedResource(document: AppleDocument): AppleResource {
  // A create response holds the new resource as the single JSON:API data object.
  const created = pickSingleResource(document);

  if (created == null) {
    throw new Error('App Store Connect returned no resource.');
  }

  return created;
}

export function pickSingleResource(document: AppleDocument): AppleResource | null {
  const resourceFields = pickFields(document.data);

  if (resourceFields == null) {
    return null;
  }

  return parseResource(resourceFields);
}

/** Relationship ids appear only for relationships named in the include parameter. */
export function pickRelationshipId(
  resourceFields: Record<string, unknown>,
  relationshipName: string,
): string | null {
  const relationships = pickFields(resourceFields['relationships']);
  const relationship = pickFields(relationships?.[relationshipName]);
  const linkedResource = pickFields(relationship?.['data']);

  if (linkedResource == null) {
    return null;
  }

  return pickString(linkedResource, 'id');
}

export function findIncludedResource(
  document: AppleDocument,
  resourceType: string,
  resourceId: string | null,
): Record<string, unknown> | null {
  const includedList: unknown = document.included;

  if (!Array.isArray(includedList)) {
    return null;
  }

  const includedResource: unknown = includedList.find(function isWantedResource(
    candidate: unknown,
  ) {
    const resourceFields = pickFields(candidate);

    return resourceFields?.['type'] == resourceType && resourceFields['id'] == resourceId;
  });

  return pickFields(includedResource);
}

/** The resources of a list document with their relationships, which AppleResource leaves out. */
export function listDocumentResources(document: AppleDocument): Record<string, unknown>[] {
  const listed: unknown = document.data;

  if (!Array.isArray(listed)) {
    return [];
  }

  const resourceFieldsList: Record<string, unknown>[] = [];

  for (const candidate of listed) {
    const resourceFields = pickFields(candidate);

    if (resourceFields != null) {
      resourceFieldsList.push(resourceFields);
    }
  }

  return resourceFieldsList;
}

/** A string attribute, such as startDate, of a resource from listDocumentResources, or null when it has none. */
export function pickListedAttribute(
  resourceFields: Record<string, unknown>,
  name: string,
): string | null {
  const attributes = pickFields(resourceFields['attributes']);

  if (attributes == null) {
    return null;
  }

  return pickString(attributes, name);
}

interface FindIncludedCustomerPriceOptions {
  document: AppleDocument;
  priceResource: Record<string, unknown>;
  relationshipName: string;
  pricePointType: string;
}

/** The customer price of the price point a listed resource links to, read from the included list. */
export function findIncludedCustomerPrice({
  document,
  priceResource,
  relationshipName,
  pricePointType,
}: FindIncludedCustomerPriceOptions): string | null {
  const pricePointId = pickRelationshipId(priceResource, relationshipName);
  const pricePoint = findIncludedResource(document, pricePointType, pricePointId);
  const pricePointAttributes = pickFields(pricePoint?.['attributes']);

  if (pricePointAttributes == null) {
    return null;
  }

  return pickString(pricePointAttributes, 'customerPrice');
}

/**
 * The full URL of the next page of a list, or null on the last page.
 * @see https://developer.apple.com/documentation/appstoreconnectapi/pagedocumentlinks
 */
export function pickNextPageUrl(document: AppleDocument): string | null {
  const pageLinks = pickFields(document.links);

  if (pageLinks == null) {
    return null;
  }

  return pickString(pageLinks, 'next');
}

export function pickAttribute(
  resource: AppleResource | null | undefined,
  name: string,
): string | null {
  const attributes = resource?.attributes;

  if (attributes == null) {
    return null;
  }

  return pickString(attributes, name);
}

/** The resources keyed by one attribute, such as locale. A resource without it is left out. */
export function mapByAttribute(
  resources: readonly AppleResource[],
  name: string,
): Map<string, AppleResource> {
  const resourcesByAttribute = new Map<string, AppleResource>();

  for (const resource of resources) {
    const attribute = pickAttribute(resource, name);

    if (attribute != null) {
      resourcesByAttribute.set(attribute, resource);
    }
  }

  return resourcesByAttribute;
}

function parseResource(candidate: unknown): AppleResource {
  const fields = requireFields(candidate, 'App Store Connect resource');
  const id = fields['id'];

  const hasId = typeof id == 'string' && id.length > 0;

  if (!hasId) {
    throw new Error('App Store Connect returned a resource with no id.');
  }

  // JSON:API leaves attributes out when a resource has none.
  const attributes = pickFields(fields['attributes']);

  return { id, attributes };
}

export function parseAppleDocument(serializedDocument: string): AppleDocument {
  const documentFields = pickFields(
    parseDocument(serializedDocument, 'App Store Connect document'),
  );

  if (documentFields == null) {
    throw new Error('App Store Connect returned invalid JSON.');
  }

  return {
    data: documentFields['data'],
    included: documentFields['included'],
    errors: documentFields['errors'],
    links: documentFields['links'],
  };
}
