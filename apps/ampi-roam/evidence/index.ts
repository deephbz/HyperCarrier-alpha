// Public read-only evidence surface for AmPi detail views.
export { EvidencePanel, type EvidencePanelProps } from "./panel.tsx";
export {
	type EvidenceTarget,
	type EvidenceSource,
	type EvidenceRow,
	type EvidenceView,
} from "./projection.ts";
export { useEvidence } from "./reader.ts";
