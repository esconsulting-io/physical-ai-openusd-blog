This repo is meant to support a blog post that we are using about OpenUSD and creating a workspace to work with OpenUSD using "SugarBun" I can't write the whole blog post now so I am just going to express a few goals that we have for this repo


1. Create the workspace: Use `python3 tools/download_data.py` (stdlib only) to download the OpenUSD dataset https://huggingface.co/datasets/nvidia/PhysicalAI-SimReady-Warehouse-01 

2. add a .agents/skills/sugarbun-executor/SKILL.md with resources of how to use sugarbun to call JS functions to analyze the OpenUSD case

3. Add 3 sample scripts:

  - create a stock list of boxes stocked in the ware house
  - create two PNGs one map and one close up of the heaviest box in the warehouse
  - calculate a safe path for a forklift to go get the heaviest box (PNG)


  for now we need to use https://github.com/esconsulting-io/sugarbun/tree/feat/allow_write but before release we will switch to the released binary. 


  The blog post will just show how GrokBot  can drive OpenUSD Analysis using this set up just by cloning this repo

