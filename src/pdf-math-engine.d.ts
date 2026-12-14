export interface LiteElement { readonly kind: string }
export const dom: {
	tags(node: LiteElement, name: string): LiteElement[];
	getAttribute(node: LiteElement, name: string): string | number | undefined;
	kind(node: LiteElement): string;
	childNodes(node: LiteElement): LiteElement[];
};
export function converter(): (tex: string, display: boolean) => LiteElement;
