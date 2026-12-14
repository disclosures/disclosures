export interface WorkspaceState {
	swapped: boolean;
	split: boolean;
	pinCollapsed: boolean;
}

export declare class DisclosureWorkspace extends HTMLElement {
	readonly state: WorkspaceState;
	swap(): void;
	toggleSplit(): void;
	togglePin(): void;
}

declare global {
	interface HTMLElementTagNameMap {
		'disclosure-workspace': DisclosureWorkspace;
	}
	interface HTMLElementEventMap {
		workspacechange: CustomEvent<WorkspaceState>;
	}
}
