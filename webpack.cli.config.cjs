const path = require("path");
const nodeExternals = require("webpack-node-externals");
const { BannerPlugin, DefinePlugin } = require("webpack");

module.exports = {
    entry: "./cli/index.ts",
    mode: "production",
    target: "node",
    module: {
        rules: [
            {
                test: /\.tsx?$/,
                use: {
                    loader: "ts-loader",
                    options: {
                        configFile: "tsconfig.cli.json"
                    }
                },
                exclude: /node_modules/
            }
        ]
    },
    resolve: {
        extensions: [".tsx", ".ts", ".js"],
        extensionAlias: {
            ".js": [".ts", ".js"]
        },
        fullySpecified: false
    },
    output: {
        filename: "cli.cjs",
        path: path.resolve(__dirname, "dist/cli"),
        library: {
            type: "commonjs2"
        }
    },
    // By default webpack replaces import.meta.url with the file URL of the
    // source on the machine that built the bundle, so the published CLI
    // looked for lib/pow.js under that machine's checkout. Keep Node's own
    // __filename (the path of cli.cjs when it runs) and derive
    // import.meta.url from it instead.
    node: {
        __filename: false,
        __dirname: false
    },
    plugins: [
        new BannerPlugin({
            banner: "#!/usr/bin/env node",
            raw: true
        }),
        new DefinePlugin({
            "import.meta.url": "require(\"url\").pathToFileURL(__filename).href"
        })
    ],
    externals: [nodeExternals({ allowlist: ["@open-rpc/client-js", "isomorphic-ws", "ws"] })]
};
