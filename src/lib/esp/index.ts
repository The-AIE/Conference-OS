export interface AddContactParams {
  email: string;
  firstName: string;
  lastName: string;
  organization?: string;
  jobTitle?: string;
  eventSlug: string;
  tags: string[];
  customFields?: Record<string, string>;
}

export interface UpdateContactParams {
  email: string;
  tags?: string[];
  customFields?: Record<string, string>;
}

export interface EspContactResult {
  externalId: string;
  email: string;
}

export interface EspContact {
  externalId: string;
  email: string;
  tags: string[];
  customFields: Record<string, string>;
}

export interface EspProviderInterface {
  addContact(params: AddContactParams): Promise<EspContactResult>;
  updateContact(params: UpdateContactParams): Promise<EspContactResult>;
  applyTag(contactId: string, tag: string): Promise<void>;
  removeTag(contactId: string, tag: string): Promise<void>;
  getContact(email: string): Promise<EspContact | null>;
}

export function getEspProvider(provider: string): EspProviderInterface | null {
  // Provider implementations will be added in Phase 5
  switch (provider) {
    case "BEEHIIV":
      // return new BeehiivProvider();
      return null;
    case "KIT":
      return null;
    case "MAILCHIMP":
      return null;
    case "ACTIVECAMPAIGN":
      return null;
    case "HUBSPOT":
      return null;
    case "SENDGRID":
      return null;
    default:
      return null;
  }
}
