#!/usr/bin/env node
import {
  main
} from "./chunk-FDNAA24V.mjs";
import "./chunk-C2SPLUSN.mjs";
import "./chunk-FP44CNRC.mjs";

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
