#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { GistStack } from '../lib/gist-stack';

const app = new cdk.App();
new GistStack(app, 'GistStack', {
  env: { region: 'us-east-1' },
});
