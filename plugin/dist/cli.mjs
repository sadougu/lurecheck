#!/usr/bin/env node
import {
  main
} from "./chunk-LJBSZHDE.mjs";
import "./chunk-36NVMUPB.mjs";
import "./chunk-VFE2ET7S.mjs";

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
