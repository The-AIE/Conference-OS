/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Public partner page (#27). Community and media partners get the same booth
 * page sponsors do, at the /partners URL they share with their members. The
 * sponsor page detects a partner tier and adds the community-code Register
 * button and the "All partners" back link.
 */
import SponsorDetailPage, {
  generateMetadata as sponsorDetailMetadata,
} from '../../sponsors/[eventSponsorId]/page';

export const generateMetadata = sponsorDetailMetadata;

export default SponsorDetailPage;
