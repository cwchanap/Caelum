import type { ChapterGoalKind, ChapterId, SandboxMapSize } from "../types";
import westEndMap from "../../assets/sunny-diorama/campaign/west-end-map.webp";
import westEndThumb from "../../assets/sunny-diorama/campaign/chapter-west-end.webp";
import laterArt from "../../assets/sunny-diorama/campaign/chapter-later.webp";

export interface ChapterGoalCopy {
  kind: ChapterGoalKind;
  target: number;
  title: string;
  description: string;
}

interface CampaignChapterBase {
  order: number;
  place: string;
  title: string;
  summary: string;
  thumbnail: string;
}

export interface PlayableChapter extends CampaignChapterBase {
  playable: true;
  id: ChapterId;
  /** Base name of the chapter's saved city, shared with the runtime. */
  cityName: string;
  chapterTitle: string;
  briefing: string;
  goals: ChapterGoalCopy[];
  startingCapital: number;
  mapSize: SandboxMapSize;
  picture: string;
  growthHint: string;
  growthHintLine: string;
  completeTitle: string;
  closingMessage: string;
  mapCredit: string;
}

export interface LaterChapter extends CampaignChapterBase {
  playable: false;
  picture: string;
}

export type CampaignChapter = PlayableChapter | LaterChapter;

export const WEST_END_CHAPTER: PlayableChapter = {
  playable: true,
  id: "westEnd",
  order: 1,
  place: "Vancouver",
  title: "The West End",
  summary: "Run the downtown bus loop",
  chapterTitle: "The West End loop",
  briefing:
    "People live close to downtown, yet most still drive. Connect Denman, Davie and Robson with a steady bus loop, and give the district room to grow.",
  goals: [
    {
      kind: "streets",
      target: 3,
      title: "Open the loop",
      description: "Run one bus line serving Denman, Davie and Robson.",
    },
    {
      kind: "residents",
      target: 80,
      title: "Grow to 80 residents",
      description: "New homes appear near stops with running buses.",
    },
    {
      kind: "transitShare",
      target: 50,
      title: "Move 50% of trips by transit",
      description: "In one day. Add buses so riders don't wait long.",
    },
  ],
  startingCapital: 90_000,
  mapSize: "medium",
  cityName: "West End",
  growthHint: "Growth is waiting for jobs",
  growthHintLine: "Zone shops or offices near a running stop.",
  completeTitle: "Chapter complete",
  closingMessage:
    "Buses now run a steady loop along Denman, Davie and Robson, and new homes have filled in around your stops. More of the West End is getting around without a car.",
  thumbnail: westEndThumb,
  picture: westEndMap,
  mapCredit:
    "Map data © OpenStreetMap contributors (openstreetmap.org/copyright)",
};

export const LATER_CHAPTERS: readonly LaterChapter[] = [
  {
    playable: false,
    order: 2,
    place: "Tokyo",
    title: "Tsukishima",
    summary: "Link the islands by bridge and metro",
    picture: laterArt,
    thumbnail: laterArt,
  },
  {
    playable: false,
    order: 3,
    place: "Hong Kong",
    title: "Mong Kok",
    summary: "Move crowds along packed main roads",
    picture: laterArt,
    thumbnail: laterArt,
  },
  {
    playable: false,
    order: 4,
    place: "London",
    title: "King's Cross",
    summary: "Untangle streets that ignore the grid",
    picture: laterArt,
    thumbnail: laterArt,
  },
];

export const CAMPAIGN_CHAPTERS: readonly CampaignChapter[] = [
  WEST_END_CHAPTER,
  ...LATER_CHAPTERS,
];

export const CHAPTER_CITY_BASE_NAMES: Record<ChapterId, string> = {
  westEnd: WEST_END_CHAPTER.cityName,
};

export const CHAPTER_PLACES: Record<ChapterId, string> = {
  westEnd: WEST_END_CHAPTER.place,
};

export const CAMPAIGN_TAGLINE =
  "Real neighbourhoods, one transport problem each.";
