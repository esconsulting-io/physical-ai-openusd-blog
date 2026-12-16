# Give a coding agent eyes on a 3D OpenUSD warehouse, with SugarBun.
#
#   make sugarbun   download SugarBun v0.1.0-rc.4 (or set SUGARBUN=/path/to/sugarbun)
#   make data       download the scene's USD files (~3.4 GB) via tools/download_data.py
#   make all        index the scene, then write every image and report to out/
#
# Run `make help` for every target. Prefer the Python downloader directly:
#   python3 tools/download_data.py scene

SHELL := /bin/sh

# ---- dataset ---------------------------------------------------------------
DATA     ?= data/warehouse
JOBS     ?= 8
CSV      := physical_ai_simready_warehouse_01.csv
DOWNLOAD := python3 tools/download_data.py --data $(DATA) --jobs $(JOBS)

# ---- SugarBun --------------------------------------------------------------
# Pinned prerelease. GitHub's /releases/latest skips prereleases, so the tag
# URL and sha256 live in tools/install_sugarbun.py. Keep the version here in
# sync with VERSION in that script.
SUGARBUN_VERSION := 0.1.0-rc.4
SUGARBUN_BIN     := .cache/sugarbun-$(SUGARBUN_VERSION)/sugarbun
# Leftover `cargo build` checkouts still work. There is no source-build target.
SUGARBUN_SRC_BIN := .cache/sugarbun/target/release/sugarbun
SUGARBUN ?= $(shell if [ -x $(SUGARBUN_BIN) ]; then echo $(SUGARBUN_BIN); \
              elif [ -x $(SUGARBUN_SRC_BIN) ]; then echo $(SUGARBUN_SRC_BIN); \
              else command -v sugarbun 2>/dev/null || echo $(SUGARBUN_BIN); fi)

# Sandbox grants and limits. The scene is large, so these raise SugarBun's
# defaults (128 MB memory, 30 s, 1 MB bodies). Nothing else is reachable.
WRITE  := --allow-write=out --max-write-mb=64
BIG    := --memory-mb=8192 --timeout-s=900 --max-body-mb=256
SMALL  := --memory-mb=4096 --timeout-s=900 --max-body-mb=64
SCENE  := --allow-read=bin,$(DATA)
CACHE  := --allow-read=out/cache

INDEX := out/cache/warehouse-index.json

# Optional JSON arguments for a script, e.g. make route ARGS='{"marginLoaded":0.8}'
ARGS ?=
RUNARGS = $(if $(ARGS),--args '$(ARGS)')

.PHONY: help all data data-catalog data-full verify clean-data sugarbun doctor \
        index stock heaviest route snapshot clean

help:
	@sed -n 's/^\([a-z-]*\):.*## \(.*\)/  make \1\t\2/p' $(MAKEFILE_LIST) | expand -t 22

all: stock heaviest route snapshot ## index the scene and write every output to out/

# ---- download (stdlib Python; see tools/download_data.py) ------------------
data: ## download the USD files the warehouse scene needs (~3.4 GB)
	$(DOWNLOAD) scene

data-catalog: ## download only the asset catalog CSV and dataset README
	$(DOWNLOAD) catalog

data-full: ## download the whole dataset (8,804 files, ~14.4 GB)
	$(DOWNLOAD) full

verify: ## check every file in data/manifest.txt is present
	$(DOWNLOAD) verify

clean-data: ## delete the downloaded dataset
	$(DOWNLOAD) clean

# ---- SugarBun --------------------------------------------------------------
sugarbun: $(SUGARBUN_BIN) ## download SugarBun v0.1.0-rc.4 and check its sha256
	@$(SUGARBUN_BIN) --version || { \
		if [ "$$(uname -s)" = Linux ]; then \
			echo "Linux builds need libjavascriptcoregtk-6.0-1 and glibc 2.39 or newer (Ubuntu 24.04 or Debian 13)."; \
		fi; \
		exit 1; \
	}

$(SUGARBUN_BIN):
	python3 tools/install_sugarbun.py

doctor: ## check the tools and data are in place
	@printf 'sugarbun  '; \
	if [ -x "$(SUGARBUN)" ]; then \
		"$(SUGARBUN)" --version || { \
			echo "found $(SUGARBUN) but it failed to start."; \
			if [ "$$(uname -s)" = Linux ]; then \
				echo "Linux builds need libjavascriptcoregtk-6.0-1 and glibc 2.39 or newer (Ubuntu 24.04 or Debian 13)."; \
			fi; \
			exit 1; \
		}; \
	else \
		echo "missing: run make sugarbun to download SugarBun v0.1.0-rc.4"; \
		exit 1; \
	fi
	@printf 'python3   '; python3 --version
	@printf 'wasm      '; wc -c < bin/usd_wasm_bg.wasm | awk '{print $$1 " bytes"}'
	@$(MAKE) --no-print-directory verify

# ---- the agent's tools -----------------------------------------------------
index: $(INDEX) ## compose the stage and cache a 2D index of it (~2 min)

$(INDEX): $(DATA)/$(CSV) lib/index.js lib/stage.js lib/catalog.js
	@mkdir -p out/cache
	$(SUGARBUN) run scripts/build-index.ts $(SCENE) $(WRITE) $(BIG)

stock: $(INDEX) ## stock list of every box -> out/stock-list.{md,csv,json}
	$(SUGARBUN) run scripts/stock-list.ts $(RUNARGS) $(CACHE) $(WRITE) $(SMALL)

heaviest: $(INDEX) ## find the heaviest box -> out/warehouse-map.png, out/heaviest-box.png
	$(SUGARBUN) run scripts/heaviest-box.ts $(RUNARGS) $(SCENE),out/cache $(WRITE) $(BIG)

route: $(INDEX) ## safe forklift route, box to dock -> out/forklift-route*.png
	$(SUGARBUN) run scripts/forklift-route.ts $(RUNARGS) $(CACHE) $(WRITE) $(SMALL)

snapshot: $(INDEX) ## full-scene 3D picture from any camera -> out/snapshot.png
	$(SUGARBUN) run scripts/snapshot.ts $(RUNARGS) $(SCENE),out/cache $(WRITE) $(BIG)

clean: ## delete the index cache (outputs in out/ are kept)
	rm -r -f -- out/cache
