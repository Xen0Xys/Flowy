import {createSwaggerBunPlugin} from "./bun-plugins/swagger";

const isCompile: boolean = process.argv.includes("--compile");

async function build(): Promise<void> {
    const result = await Bun.build({
        entrypoints: ["./src/app.ts"],
        format: "esm",
        outdir: "./dist",
        target: "bun",
        compile: isCompile ? {target: "bun-windows-x64-baseline", outfile: `${process.env.APP_NAME}.exe`} : false,
        plugins: [createSwaggerBunPlugin()],
        external: [
            "@nestjs/websockets",
            "@nestjs/websockets/*",
            "@nestjs/microservices",
            "@nestjs/microservices/*",
            "@fastify/multipart",
            "@fastify/view",
            "class-transformer/storage",
            "@nestjs/platform-express",
            "@nestjs/typeorm",
            "typeorm",
            // Native module: loaded from node_modules at runtime.
            "argon2",
        ],
        minify: {
            whitespace: true,
            syntax: true,
        },
    });

    if (!result.success) {
        for (const log of result.logs) console.error(log);
        process.exit(1);
    }
}

build().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
});
