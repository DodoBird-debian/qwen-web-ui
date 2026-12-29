import type { Input } from "../api/contract";
import type { EndpointConnections, ModelVariant } from "../api/endpoints";
import type { JobManager, SavedJob } from "../api/jobs";
import type { RunpodClient } from "../api/runpod";
import type { GenerationActivity } from "../components/generation-activity";
import type { ImageHistory } from "../components/image-history";
import type { ReusedInpaint } from "../components/projects";
import type { ResultsPanel } from "../components/results";
import type { RibbonController } from "../components/ribbon";
import type { RunControls } from "../components/run-controls";
import type { SettingsPanel } from "../components/settings";
import type { PreparedInpaint } from "../editor/inpaint";
import type { MaskEditor } from "../editor/mask-editor";
import type { Profile } from "../estimates/memory";
import type { RuntimeProfile } from "../estimates/runtime-profile";
import type { SubmissionGuard } from "../generation/submission-guard";
import type { Reference } from "../references/images";
import type { EditPreparationCache } from "../resources/edit-preparation";

export type Mode = "generate" | "edit" | "inpaint";

export interface ReadyRequest {
  body: string;
  bytes: number;
  input: Input;
  inpaint?: PreparedInpaint["snapshot"];
  compileVariant: (value: string) => string;
}

export interface StudioState {
  mode: Mode;
  lastEdit: string;
  workspaceView: "editor" | "results";
  references: Reference[];
  profile: Profile;
  profileManual: boolean;
  endpoint: string;
  working: boolean;
  submitting: boolean;
  autoFitting: boolean;
  ready: ReadyRequest | undefined;
  reusedInpaint: { edit: ReusedInpaint; guides: Blob[] } | undefined;
  historyLimit: number;
  displayedJob: string;
  viewedJob: SavedJob | undefined;
  submittedDraft: string | undefined;
}

export interface StudioServices {
  state: StudioState;
  ribbon: RibbonController;
  connections: EndpointConnections;
  modelProfiles: Partial<Record<ModelVariant, RuntimeProfile>>;
  preparationCache: EditPreparationCache;
  prompt: HTMLTextAreaElement;
  negative: HTMLTextAreaElement;
  variants: HTMLTextAreaElement;
  runControls: RunControls;
  settings: SettingsPanel;
  editor: MaskEditor;
  results: ResultsPanel;
  imageHistory: ImageHistory;
  submissionGuard: SubmissionGuard;
  manager: JobManager;
  activity: GenerationActivity;
}
