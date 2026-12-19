// Older booking entities and private claims stored the Play Tennis ID as reference.
export function bookingReference(row?: Record<string, unknown>) {
    const value = row?.ext_reference ?? row?.reference;
    return typeof value === "string" ? value : undefined;
}

export const bookingProvider = "play_tennis";
