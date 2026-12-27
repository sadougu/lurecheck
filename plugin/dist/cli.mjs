#!/usr/bin/env node
import {
  main
} from "./chunk-MDXP5J7E.mjs";
import "./chunk-B5JP5NT4.mjs";
import "./chunk-BEUKBFYB.mjs";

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
