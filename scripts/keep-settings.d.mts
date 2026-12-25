export function keepSettings<T>(call: (method: string, input?: any) => Promise<any>, run: () => Promise<T>): Promise<T>;
