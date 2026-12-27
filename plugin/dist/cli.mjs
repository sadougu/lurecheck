#!/usr/bin/env node
import {
  main
} from "./chunk-BRSAEGMF.mjs";
import "./chunk-7FB6SVKB.mjs";
import "./chunk-OYDAQUYZ.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
