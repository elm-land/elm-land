load helpers

# Copies the hello world example to tests/tmp/<name>
function copyHelloWorld {
  mkdir -p tests/tmp
  rm -rf tests/tmp/$1
  cp -r ../../examples/01-hello-world tests/tmp/$1
  rm -rf tests/tmp/$1/.elm-land tests/tmp/$1/elm-stuff tests/tmp/$1/dist
}

# Sets "app.build" in ./elm-land.json to the given JSON
function setBuildConfig {
  node -e '
    let fs = require("fs")
    let config = JSON.parse(fs.readFileSync("elm-land.json", "utf-8"))
    config.app.build = JSON.parse(process.argv[1])
    fs.writeFileSync("elm-land.json", JSON.stringify(config, null, 2))
  ' "$1"
}

# An interop file that code-splits two chunks: "lazy" and "onDemand"
function addCodeSplitInterop {
  echo 'export const onReady = () => { import("./lazy.js"); import("./onDemand.js") }' > src/interop.js
  echo 'export const lazy = 1' > src/lazy.js
  echo 'export const onDemand = 2' > src/onDemand.js
}

# Succeeds when puppeteer is installed and can start a browser here
function canLaunchBrowser {
  node -e '
    import(require.resolve("puppeteer"))
      .then(async (m) => {
        let browser = await m.default.launch({ headless: true, args: ["--no-sandbox"] })
        await browser.close()
      })
      .catch(() => process.exit(1))
  ' 2>/dev/null
}

@test "'elm-land build' output is unchanged when the advanced block is absent or has nothing to do" {
  copyHelloWorld advanced-absent
  cd tests/tmp/advanced-absent

  run elm-land build
  expectToPass
  cp dist/index.html index.before.html

  setBuildConfig '{ "advanced": { "modulepreload": {} } }'
  run elm-land build
  expectToPass

  run cmp index.before.html dist/index.html
  expectToPass
  expectFileDoesNotExist dist/shell.html

  cd ../../..
}

@test "'elm-land build' adds modulepreload hints for code-split chunks" {
  copyHelloWorld advanced-modulepreload
  cd tests/tmp/advanced-modulepreload
  addCodeSplitInterop
  setBuildConfig '{ "advanced": { "modulepreload": { "exclude": ["^onDemand-"] } } }'

  run elm-land build
  expectToPass
  expectOutputContains "modulepreload: 1 chunk"

  expectFileContains dist/index.html '<link rel="modulepreload" crossorigin href="/assets/lazy-'
  run grep -c 'rel="modulepreload"' dist/index.html
  [ "$output" = "1" ]
  run grep -q 'modulepreload.*onDemand-' dist/index.html
  expectToFail

  cd ../../..
}

@test "'elm-land build' hints only the chunks of the current build after a rebuild" {
  copyHelloWorld advanced-rebuild
  cd tests/tmp/advanced-rebuild
  addCodeSplitInterop
  setBuildConfig '{ "advanced": { "modulepreload": { "exclude": ["^onDemand-"] } } }'

  run elm-land build
  expectToPass

  echo 'export const lazy = "second build"' > src/lazy.js
  run elm-land build
  expectToPass
  expectOutputContains "modulepreload: 1 chunk"

  run grep -c 'rel="modulepreload"' dist/index.html
  [ "$output" = "1" ]
  run grep -q 'modulepreload[^>]*/assets/index-' dist/index.html
  expectToFail

  hinted=$(grep -o 'modulepreload" crossorigin href="/assets/[^"]*"' dist/index.html | sed 's/.*href="\///; s/"$//')
  expectFileContains "dist/$hinted" 'second build'

  cd ../../..
}

@test "'elm-land build' names the broken key in app.build.advanced" {
  copyHelloWorld advanced-invalid
  cd tests/tmp/advanced-invalid
  setBuildConfig '{ "advanced": { "prerender": { "routes": "/", "criticalCss": "yes" } } }'

  run elm-land build
  expectToFail
  expectOutputContains "app.build.advanced.prerender.routes"
  expectOutputContains "app.build.advanced.prerender.criticalCss"

  cd ../../..
}

@test "'elm-land build' explains how to install puppeteer for prerender" {
  copyHelloWorld advanced-no-puppeteer
  cd tests/tmp/advanced-no-puppeteer
  if node -e 'require.resolve("puppeteer")' 2>/dev/null; then
    cd ../../..
    skip "puppeteer is installed"
  fi
  setBuildConfig '{ "advanced": { "prerender": { "routes": ["/"] } } }'

  run elm-land build
  expectToFail
  expectOutputContains "npm install --save-dev puppeteer"

  cd ../../..
}

@test "'elm-land build' prerenders routes into dist" {
  copyHelloWorld advanced-prerender
  cd tests/tmp/advanced-prerender
  if ! canLaunchBrowser; then
    cd ../../..
    # CI sets this so a missing browser fails instead of skipping
    [ "$ELM_LAND_TEST_PRERENDER" != "required" ]
    skip "puppeteer is not installed or cannot start a browser"
  fi
  setBuildConfig '{ "advanced": { "prerender": { "routes": ["/", "/about", "/docs/v1.2"], "shell": "spa/shell.html", "noSandbox": true } } }'

  run elm-land build
  expectToPass

  expectFileContains dist/index.html '<body>Hello, world!</body>'
  [ -f dist/about/index.html ]
  [ -f dist/docs/v1.2/index.html ]
  [ -f dist/spa/shell.html ]
  run grep -q 'HTTP ERROR' dist/docs/v1.2/index.html
  expectToFail
  run grep -c 'Hello, world!' dist/spa/shell.html
  [ "$output" = "0" ]

  cd ../../..
}

@test "cleanup" {
  cleanupTmpFolder
}
