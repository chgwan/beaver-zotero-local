/**
 * Build-time backend settings.
 *
 * Local-only builds do not connect to Beaver servers and always return empty
 * backend configuration strings.
 */

export interface BackendConfiguration {
    apiBaseUrl: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
}

/** Empty backend configuration in local-only builds (no Beaver servers). */
export function buildBackendConfiguration(): BackendConfiguration {
    return {
        apiBaseUrl: "",
        supabaseUrl: "",
        supabaseAnonKey: "",
    };
}

/** Whether every Beaver server setting is present. */
export function hasBackendConfiguration(
    values: BackendConfiguration = buildBackendConfiguration(),
): boolean {
    return Boolean(values.apiBaseUrl && values.supabaseUrl && values.supabaseAnonKey);
}

/**
 * The local-mode state for this plugin load. A build without server settings
 * is always local, whatever the preference says; otherwise the preference decides.
 */
export function resolveLocalMode(
    preference: unknown,
    backendConfigured: boolean,
): { localMode: boolean; forced: boolean } {
    const forced = !backendConfigured;
    return { localMode: forced || preference === true, forced };
}
