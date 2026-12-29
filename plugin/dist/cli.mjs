#!/usr/bin/env node
import {
  main
} from "./chunk-JASLSY35.mjs";
import "./chunk-BMZZ3AOX.mjs";
import "./chunk-HSUIKCS5.mjs";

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
