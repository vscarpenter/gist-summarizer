import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as route53Targets from 'aws-cdk-lib/aws-route53-targets';
import { Construct } from 'constructs';
import * as path from 'path';
import { createHash } from 'crypto';

const DOMAIN_NAME = 'gist.vinny.dev';
const HOSTED_ZONE_DOMAIN = 'vinny.dev';
const LAMBDA_MEMORY_MB = 256;
const LAMBDA_TIMEOUT_SECONDS = 30;
const LAMBDA_RESERVED_CONCURRENCY = 10;
const BEDROCK_MODEL_ID = 'us.anthropic.claude-3-5-sonnet-20241022-v2:0';
const DYNAMO_TABLE_NAME = 'GistArticles';
const API_STAGE_NAME = 'prod';
const API_THROTTLE_RATE = 10;
const API_THROTTLE_BURST = 20;
const API_DAILY_QUOTA = 1000;
const ALARM_ERROR_THRESHOLD = 5;
const ALARM_EVALUATION_PERIODS = 1;
const HSTS_MAX_AGE_SECONDS = 63072000;

export class GistStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const frontendBucket = this.createFrontendBucket();
    const articlesTable = this.createArticlesTable();
    const securityHeaders = this.createSecurityHeadersPolicy();

    const hostedZone = this.lookupHostedZone();
    const certificate = this.createCertificate(hostedZone);
    const distribution = this.createCloudFrontDistribution(frontendBucket, securityHeaders, certificate);
    this.createDnsRecord(hostedZone, distribution);

    const allowedOrigin = `https://${DOMAIN_NAME}`;
    const lambdaFunctions = this.createLambdaFunctions(articlesTable, allowedOrigin);

    const api = this.createApiGateway(lambdaFunctions, allowedOrigin);
    const apiKeyValue = this.createApiKeyAuth(api);
    this.addApiOriginToDistribution(distribution, api, apiKeyValue);
    this.deployFrontend(frontendBucket, distribution);

    const alarmTopic = this.createAlarmTopic();
    this.createLambdaAlarms(lambdaFunctions, alarmTopic);

    this.createOutputs(distribution, api, frontendBucket);
  }

  private createFrontendBucket(): s3.Bucket {
    return new s3.Bucket(this, 'FrontendBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      autoDeleteObjects: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }

  private createArticlesTable(): dynamodb.Table {
    const table = new dynamodb.Table(this, 'ArticlesTable', {
      tableName: DYNAMO_TABLE_NAME,
      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    table.addGlobalSecondaryIndex({
      indexName: 'createdAt-index',
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    return table;
  }

  private createSecurityHeadersPolicy(): cloudfront.ResponseHeadersPolicy {
    return new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      responseHeadersPolicyName: 'GistSecurityHeaders',
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: https:",
            "connect-src 'self'",
            "font-src 'self'",
            "object-src 'none'",
            "frame-ancestors 'none'",
            "base-uri 'self'",
            "form-action 'self'",
          ].join('; '),
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: {
          frameOption: cloudfront.HeadersFrameOption.DENY,
          override: true,
        },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: cdk.Duration.seconds(HSTS_MAX_AGE_SECONDS),
          includeSubdomains: true,
          override: true,
        },
        xssProtection: {
          protection: true,
          modeBlock: true,
          override: true,
        },
      },
    });
  }

  private lookupHostedZone(): route53.IHostedZone {
    return route53.HostedZone.fromLookup(this, 'HostedZone', {
      domainName: HOSTED_ZONE_DOMAIN,
    });
  }

  private createCertificate(hostedZone: route53.IHostedZone): acm.Certificate {
    return new acm.Certificate(this, 'Certificate', {
      domainName: DOMAIN_NAME,
      validation: acm.CertificateValidation.fromDns(hostedZone),
    });
  }

  private createDnsRecord(
    hostedZone: route53.IHostedZone,
    distribution: cloudfront.Distribution,
  ): void {
    new route53.ARecord(this, 'AliasRecord', {
      zone: hostedZone,
      recordName: DOMAIN_NAME,
      target: route53.RecordTarget.fromAlias(
        new route53Targets.CloudFrontTarget(distribution),
      ),
    });
  }

  private createCloudFrontDistribution(
    frontendBucket: s3.Bucket,
    securityHeaders: cloudfront.ResponseHeadersPolicy,
    certificate: acm.ICertificate,
  ): cloudfront.Distribution {
    return new cloudfront.Distribution(this, 'Distribution', {
      domainNames: [DOMAIN_NAME],
      certificate,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(frontendBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      defaultRootObject: 'index.html',
      errorResponses: [
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
        },
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });
  }

  private createLambdaFunctions(
    articlesTable: dynamodb.Table,
    allowedOrigin: string,
  ): Record<string, lambda.Function> {
    const lambdasDirectory = path.join(__dirname, '../../backend/lambdas');
    const handlerNames = ['postArticle', 'getArticles', 'searchArticles'];

    const sharedEnvironment: Record<string, string> = {
      TABLE_NAME: articlesTable.tableName,
      BEDROCK_MODEL_ID,
      ALLOWED_ORIGIN: allowedOrigin,
    };

    const functions: Record<string, lambda.Function> = {};

    for (const handlerName of handlerNames) {
      const fn = new lambda.Function(this, `${handlerName}Function`, {
        runtime: lambda.Runtime.NODEJS_20_X,
        handler: `${handlerName}.handler`,
        code: lambda.Code.fromAsset(lambdasDirectory),
        memorySize: LAMBDA_MEMORY_MB,
        timeout: cdk.Duration.seconds(LAMBDA_TIMEOUT_SECONDS),
        reservedConcurrentExecutions: LAMBDA_RESERVED_CONCURRENCY,
        environment: sharedEnvironment,
      });

      functions[handlerName] = fn;
    }

    // Least-privilege: only postArticle needs write access
    articlesTable.grantReadWriteData(functions['postArticle']);
    articlesTable.grantReadData(functions['getArticles']);
    articlesTable.grantReadData(functions['searchArticles']);

    this.grantBedrockAccess(functions['postArticle']);

    return functions;
  }

  private grantBedrockAccess(lambdaFunction: lambda.Function): void {
    lambdaFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [
          `arn:aws:bedrock:${this.region}::foundation-model/anthropic.*`,
          `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/us.anthropic.*`,
        ],
      }),
    );
  }

  private createApiGateway(
    lambdaFunctions: Record<string, lambda.Function>,
    allowedOrigin: string,
  ): apigateway.RestApi {
    const api = new apigateway.RestApi(this, 'GistApi', {
      restApiName: 'Gist API',
      deployOptions: {
        stageName: API_STAGE_NAME,
        throttlingRateLimit: API_THROTTLE_RATE,
        throttlingBurstLimit: API_THROTTLE_BURST,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: [allowedOrigin],
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        allowHeaders: ['Content-Type'],
      },
    });

    const apiResource = api.root.addResource('api');
    const methodOptions = { apiKeyRequired: true };

    const articlesResource = apiResource.addResource('articles');
    articlesResource.addMethod(
      'POST',
      new apigateway.LambdaIntegration(lambdaFunctions['postArticle']),
      methodOptions,
    );
    articlesResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(lambdaFunctions['getArticles']),
      methodOptions,
    );

    const searchResource = apiResource.addResource('search');
    searchResource.addMethod(
      'GET',
      new apigateway.LambdaIntegration(lambdaFunctions['searchArticles']),
      methodOptions,
    );

    return api;
  }

  /**
   * Creates an API key + usage plan for API Gateway, and returns the key value
   * so it can be injected as a CloudFront origin custom header.
   */
  private createApiKeyAuth(api: apigateway.RestApi): string {
    // Deterministic key derived from stack name — stable across deploys
    const apiKeyValue = createHash('sha256')
      .update(`${this.stackName}-cloudfront-api-key-v1`)
      .digest('hex')
      .slice(0, 40);

    const apiKey = api.addApiKey('CloudFrontApiKey', {
      apiKeyName: 'GistCloudFrontKey',
      value: apiKeyValue,
    });

    const usagePlan = api.addUsagePlan('UsagePlan', {
      name: 'GistStandardPlan',
      throttle: {
        rateLimit: API_THROTTLE_RATE,
        burstLimit: API_THROTTLE_BURST,
      },
      quota: {
        limit: API_DAILY_QUOTA,
        period: apigateway.Period.DAY,
      },
    });

    usagePlan.addApiKey(apiKey);
    usagePlan.addApiStage({ stage: api.deploymentStage });

    return apiKeyValue;
  }

  private addApiOriginToDistribution(
    distribution: cloudfront.Distribution,
    api: apigateway.RestApi,
    apiKeyValue: string,
  ): void {
    const apiDomainName = `${api.restApiId}.execute-api.${this.region}.amazonaws.com`;

    // CloudFront injects x-api-key on every request to API Gateway.
    // Clients never see or send this header — it's infrastructure-level auth.
    const apiOrigin = new origins.HttpOrigin(apiDomainName, {
      originPath: `/${API_STAGE_NAME}`,
      customHeaders: { 'x-api-key': apiKeyValue },
    });

    distribution.addBehavior('/api/*', apiOrigin, {
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
    });
  }

  private deployFrontend(
    frontendBucket: s3.Bucket,
    distribution: cloudfront.Distribution,
  ): void {
    new s3deploy.BucketDeployment(this, 'FrontendDeployment', {
      sources: [s3deploy.Source.asset(path.join(__dirname, '../../frontend'))],
      destinationBucket: frontendBucket,
      distribution,
      distributionPaths: ['/*'],
    });
  }

  private createAlarmTopic(): sns.Topic {
    return new sns.Topic(this, 'AlarmTopic', {
      topicName: 'GistLambdaAlarms',
      displayName: 'Gist Lambda Error Alarms',
    });
  }

  private createLambdaAlarms(
    lambdaFunctions: Record<string, lambda.Function>,
    alarmTopic: sns.Topic,
  ): void {
    for (const [name, fn] of Object.entries(lambdaFunctions)) {
      const errorAlarm = new cloudwatch.Alarm(this, `${name}ErrorAlarm`, {
        alarmName: `Gist-${name}-Errors`,
        alarmDescription: `${name} Lambda error rate exceeded threshold`,
        metric: fn.metricErrors({
          period: cdk.Duration.minutes(5),
          statistic: 'Sum',
        }),
        threshold: ALARM_ERROR_THRESHOLD,
        evaluationPeriods: ALARM_EVALUATION_PERIODS,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });

      errorAlarm.addAlarmAction(new cloudwatchActions.SnsAction(alarmTopic));
    }
  }

  private createOutputs(
    distribution: cloudfront.Distribution,
    api: apigateway.RestApi,
    frontendBucket: s3.Bucket,
  ): void {
    new cdk.CfnOutput(this, 'CloudFrontURL', {
      value: `https://${DOMAIN_NAME}`,
    });

    new cdk.CfnOutput(this, 'ApiGatewayURL', {
      value: api.url,
    });

    new cdk.CfnOutput(this, 'S3BucketName', {
      value: frontendBucket.bucketName,
    });
  }
}
