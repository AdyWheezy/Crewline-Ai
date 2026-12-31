/** "(2) Now - Crewline": the count comes first, because a narrow tab shows only the start. */
export const tabTitle = (page: string, needs: number): string => `${needs ? `(${needs}) ` : ''}${page ? `${page} - ` : ''}Crewline`;
