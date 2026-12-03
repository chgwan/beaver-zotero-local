import process from "node:process";

/** Resolve identical build configuration for both bundles and the graph gate. */
export function loadBuildEnvironment({
    mode,
    env = process.env,
    argv = process.argv,
} = {}) {
    if (mode && env.NODE_ENV && mode !== env.NODE_ENV) {
        throw new Error("Build mode and NODE_ENV disagree");
    }
    const development = argv.includes("serve") || argv.includes("--dev");
    const runtimeMode =
        env.NODE_ENV || mode || (development ? "development" : "production");
    const buildEnv = env.BUILD_ENV || runtimeMode;
    const definitions = {
        "process.env.WEBAPP_BASE_URL": JSON.stringify(""),
    };
    return { mode: runtimeMode, buildEnv, definitions };
}
