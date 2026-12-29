#!/usr/bin/env node
import {
  main
} from "./chunk-DPUD52YG.mjs";
import "./chunk-OEFOUUC3.mjs";
import "./chunk-Z6HNLAHA.mjs";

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
