#!/usr/bin/env node
import {
  main
} from "./chunk-YHWRROV7.mjs";
import "./chunk-SX5MPULC.mjs";
import "./chunk-AWXLDR76.mjs";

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
