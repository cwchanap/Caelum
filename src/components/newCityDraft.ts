import type {
  DrivingSide,
  EconomyPreset,
  SandboxMapSize,
  SandboxTemplateId,
} from "../domain/types";
import { NEW_CITY_DEFAULTS } from "../scenario/sandbox";

/** The player's raw New City choices, including picks hidden by West End's
 *  fixed size and driving side. */
export interface NewCityDraft {
  name: string;
  economyPreset: EconomyPreset;
  templateId: SandboxTemplateId;
  pickedMapSize: SandboxMapSize;
  pickedDrivingSide: DrivingSide;
}

export function createNewCityDraft(): NewCityDraft {
  return {
    name: "",
    economyPreset: NEW_CITY_DEFAULTS.economyPreset,
    templateId: NEW_CITY_DEFAULTS.templateId,
    pickedMapSize: NEW_CITY_DEFAULTS.mapSize,
    pickedDrivingSide: NEW_CITY_DEFAULTS.drivingSide,
  };
}
