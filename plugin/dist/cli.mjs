#!/usr/bin/env node
import {
  main
} from "./chunk-IPYAXVYQ.mjs";
import "./chunk-XM2LFNYT.mjs";
import "./chunk-7OPMN5QL.mjs";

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
