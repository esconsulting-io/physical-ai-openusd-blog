# Give a coding agent eyes on a 3D OpenUSD warehouse, with SugarBun.
#
#   make sugarbun   build the SugarBun CLI (or set SUGARBUN=/path/to/sugarbun)
#   make data       download the scene's USD files (~3.4 GB) with curl, no HF CLI
#   make all        index the scene, then write every image and report to out/
#
# Run `make help` for every target.

SHELL := /bin/sh

# ---- dataset ---------------------------------------------------------------
HF_REPO  ?= nvidia/PhysicalAI-SimReady-Warehouse-01
HF_REV   ?= c7fe115cb79c7ddbd0532630d7768b5736b0ecc4
HF_BASE  ?= https://huggingface.co/datasets/$(HF_REPO)/resolve/$(HF_REV)
DATA     ?= data/warehouse
JOBS     ?= 8
CSV      := physical_ai_simready_warehouse_01.csv

# ---- SugarBun --------------------------------------------------------------
# Until esconsulting-io/sugarbun PR #47 (--allow-write) is merged and released,
# build it from that branch at a pinned commit.
SUGARBUN_REPO  ?= https://github.com/esconsulting-io/sugarbun.git
SUGARBUN_REV   ?= fe92c1476a3747625a5890fb36989adfa8ebba19
SUGARBUN_SRC   := .cache/sugarbun
SUGARBUN_LOCAL := $(SUGARBUN_SRC)/target/release/sugarbun
SUGARBUN ?= $(shell if [ -x $(SUGARBUN_LOCAL) ]; then echo $(SUGARBUN_LOCAL); \
              else command -v sugarbun 2>/dev/null || echo $(SUGARBUN_LOCAL); fi)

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

# ---- download --------------------------------------------------------------
data: data-catalog ## download the USD files the warehouse scene needs (~3.4 GB)
	@echo "Downloading $$(grep -vc '^#' data/manifest.txt) files to $(DATA)/ ($(JOBS) at a time)..."
	@grep -v '^#' data/manifest.txt | HF_BASE=$(HF_BASE) DATA=$(DATA) \
	  xargs -P $(JOBS) -I{} sh tools/fetch-one.sh "{}"
	@$(MAKE) --no-print-directory verify

data-catalog: ## download only the asset catalog CSV and dataset README
	@mkdir -p $(DATA)
	@HF_BASE=$(HF_BASE) DATA=$(DATA) sh tools/fetch-one.sh $(CSV)
	@HF_BASE=$(HF_BASE) DATA=$(DATA) sh tools/fetch-one.sh README.md

data-full: ## download the whole dataset (8,804 files, ~14.4 GB)
	@grep -v '^#' data/manifest-full.txt | tr '\n' '\0' | HF_BASE=$(HF_BASE) DATA=$(DATA) \
	  xargs -0 -P $(JOBS) -I{} sh tools/fetch-one.sh "{}"

verify: ## check every file in data/manifest.txt is present
	@missing=$$(grep -v '^#' data/manifest.txt | while read -r p; do [ -s "$(DATA)/$$p" ] || echo "$$p"; done); \
	 if [ -n "$$missing" ]; then echo "$$missing" | head; echo "missing $$(echo "$$missing" | wc -l) files: run make data"; exit 1; \
	 else echo "ok: all $$(grep -vc '^#' data/manifest.txt) scene files present in $(DATA)/"; fi

clean-data: ## delete the downloaded dataset
	rm -r -f -- data/warehouse

# ---- SugarBun --------------------------------------------------------------
sugarbun: $(SUGARBUN_LOCAL) ## build SugarBun from the pinned commit (needs git + cargo)

$(SUGARBUN_LOCAL):
	@[ -d $(SUGARBUN_SRC)/.git ] || git clone --filter=blob:none $(SUGARBUN_REPO) $(SUGARBUN_SRC)
	cd $(SUGARBUN_SRC) && git fetch -q origin $(SUGARBUN_REV) && git checkout -q $(SUGARBUN_REV)
	cd $(SUGARBUN_SRC) && cargo build --locked --release -p sugarbun-cli

doctor: ## check the tools and data are in place
	@printf 'sugarbun  '; $(SUGARBUN) --version 2>/dev/null || { echo "missing: make sugarbun"; exit 1; }
	@printf 'curl      '; curl --version | head -1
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
