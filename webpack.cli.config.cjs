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
    // source file on the machine that builds the bundle, a path that does not
    // exist where the CLI is installed. Node's own __filename is the path of
    // the running cli.cjs, so keep it and derive import.meta.url from it:
    // src/pow/pow.ts then finds lib/pow.js in the installed package.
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
