import type { Action } from "./api/lifecycle";
import type { Resource } from "./api/resources";

// No authenticated capability contract exists yet. Inventory visibility,
// permissions and health cannot establish execution availability.
export function verifiedActions(_item: Resource): readonly Action[] {
  return [];
}
