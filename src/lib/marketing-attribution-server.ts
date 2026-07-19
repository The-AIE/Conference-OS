/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { cookies } from "next/headers";
import {
  registrationAttributionDataFromCookies,
  type UtmTouchInput,
} from "@/lib/marketing-attribution";

export async function registrationAttributionData(current?: UtmTouchInput) {
  const cookieStore = await cookies();
  return registrationAttributionDataFromCookies(
    (name) => cookieStore.get(name)?.value,
    current,
  );
}
