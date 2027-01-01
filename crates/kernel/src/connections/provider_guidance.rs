//! A dated, offline documentation lookup, not an account or capability probe.
//! Match only the already-normalized base URL and the actual protocol.
use serde_json::{json, Value};

pub(super) fn lookup(base: &str, protocol: &str) -> Option<Value> {
    const OPENAI: &str =
        "https://developers.openai.com/api/reference/resources/models/methods/list";
    const ANTHROPIC: &str = "https://platform.claude.com/docs/en/api/models/list";
    const GEMINI: &str = "https://aistudio.google.com/api-reference/models/list-models";
    const KIMI: &str = "https://platform.kimi.com/docs/api/list-models";
    const KIMI_CODE: &str = "https://www.kimi.com/code/docs/en/";
    const DEEPSEEK_LIST: &str = "https://api-docs.deepseek.com/api/list-models/";
    const DASHSCOPE: &str = "https://help.aliyun.com/zh/model-studio/base-url";
    const DASHSCOPE_LIST: &str = "https://help.aliyun.com/zh/model-studio/list-models";
    const TOKEN_PLAN: &str = "https://help.aliyun.com/zh/model-studio/token-plan-faq";
    const CODING_PLAN: &str = "https://help.aliyun.com/zh/model-studio/coding-plan-faq";
    const CLAUDE_CODE: &str = "https://help.aliyun.com/zh/model-studio/claude-code/";
    const GLM: &str = "https://docs.bigmodel.cn/cn/guide/start/quick-start";
    const GLM_CODE: &str = "https://docs.bigmodel.cn/cn/coding-plan/tool/others";
    const MINIMAX_CN_OPENAI: &str =
        "https://platform.minimax.cn/docs/api-reference/models/openai/list-models";
    const MINIMAX_CN_ANTHROPIC: &str =
        "https://platform.minimax.cn/docs/api-reference/models/anthropic/list-models";
    const MINIMAX_GLOBAL_OPENAI: &str =
        "https://platform.minimax.io/docs/api-reference/models/openai/list-models";
    const MINIMAX_GLOBAL_ANTHROPIC: &str =
        "https://platform.minimax.io/docs/api-reference/models/anthropic/list-models";
    const MINIMAX_CN_PLAN: &str = "https://platform.minimax.cn/docs/m-plan/faq";
    const MINIMAX_GLOBAL_PLAN: &str = "https://platform.minimax.io/docs/m-plan/faq";
    const MINIMAX_DEFAULT_NOTE: &str =
        "官方同一地址的模型目录。普通按量与 M Plan 使用不同凭据；M Plan 面向个人交互，生产建议按量付费，额度用完后可能扣减积分包。不能仅凭地址确认账户资格、计费或使用范围。";
    let (provider, catalog, scope, runtime, source, related, note) = match (base, protocol) {
        ("https://api.openai.com/v1", "chat" | "responses") =>
            ("openai","sameEndpoint","standardApiEndpoint","standardApi",OPENAI,None,"官方 Models API 支持分页；目录本身不证明账号实际调用权限，也不代表免费。"),
        ("https://api.anthropic.com/v1", "anthropic") =>
            ("anthropic","sameEndpoint","standardApiEndpoint","standardApi",ANTHROPIC,None,"官方模型目录支持分页；退役模型默认不在普通列表。"),
        ("https://generativelanguage.googleapis.com/v1beta", "gemini") =>
            ("gemini","sameEndpoint","standardApiEndpoint","standardApi",GEMINI,None,"官方 Models API 支持分页；列表并不等于调用权限。"),
        ("https://api.moonshot.cn/v1", "chat") =>
            ("kimi","sameEndpoint","standardApiEndpoint","standardApi",KIMI,Some("https://platform.kimi.com/docs/pricing/chat"),"开放平台与 Kimi Code 会员不等同。"),
        ("https://api.deepseek.com", "chat") =>
            ("deepseek","sameEndpoint","standardApiEndpoint","standardApi",DEEPSEEK_LIST,Some("https://api-docs.deepseek.com/"),"官方 Chat Completions 与模型目录使用根路径；目录本身不证明账号权限、可用模型或计费。"),
        ("https://api.deepseek.com", "responses") =>
            ("deepseek","sameEndpoint","standardApiEndpoint","standardApi",DEEPSEEK_LIST,Some("https://api-docs.deepseek.com/guides/responses_api/"),"官方 Responses 与模型目录使用根路径；目录本身不证明模型支持 Responses、账号权限或计费。"),
        ("https://api.deepseek.com/anthropic/v1", "anthropic") =>
            ("deepseek","separateDocumentedCatalog","standardApiEndpoint","standardApi",DEEPSEEK_LIST,Some("https://api-docs.deepseek.com/zh-cn/api/create-message/"),"官方 Messages 接口位于 /anthropic/v1，目录文档给出根路径 /models；未确认此 Messages 地址的模型目录，不自动改地址或转送密钥。"),
        ("https://api.deepseek.com/v1", "chat") =>
            ("deepseek","separateDocumentedCatalog","standardApiEndpoint","standardApi","https://api-docs.deepseek.com/api/list-models/",None,"官方目录文档给出根路径 /models；未确认当前 /v1/models 等价，不自动改地址或转送密钥。"),
        ("https://dashscope.aliyuncs.com/compatible-mode/v1", "chat") =>
            ("qwen","separateDocumentedCatalog","standardApiEndpoint","standardApi",DASHSCOPE_LIST,Some(DASHSCOPE),"官方模型目录使用业务空间和地域对应的原生接口，不能假设当前兼容地址提供同一目录，不自动改地址。"),
        ("https://dashscope.aliyuncs.com/apps/anthropic/v1", "anthropic") =>
            ("qwen","manual","standardApiEndpoint","standardApi",CLAUDE_CODE,Some(DASHSCOPE),"此兼容入口文档描述对话调用，未提供模型列表；可查阅官方文档手填。"),
        ("https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", "chat" | "responses") =>
            ("qwen","unknown","tokenPlanEndpoint","approvedInteractiveToolsOnly",DASHSCOPE,Some(TOKEN_PLAN),"厂商说明套餐限指定 AI 工具交互，不适用于任意后端服务；未确认此地址的模型目录。不能仅凭 URL 认定套餐、计费或数据使用条款。"),
        ("https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic/v1", "anthropic") =>
            ("qwen","manual","tokenPlanEndpoint","approvedInteractiveToolsOnly",DASHSCOPE,Some(TOKEN_PLAN),"套餐限指定 AI 工具交互；此对话入口无已核验模型目录。不能仅凭 URL 认定套餐或数据使用条款。"),
        ("https://coding.dashscope.aliyuncs.com/v1", "chat") |
        ("https://coding.dashscope.aliyuncs.com/apps/anthropic/v1", "anthropic") =>
            ("qwen","manual","codingPlanEndpoint","approvedInteractiveToolsOnly",CODING_PLAN,Some(DASHSCOPE),"厂商说明 Coding Plan 无模型列表 API，模型需查官方文档；套餐限指定 AI 工具交互，不是通用后端 API。"),
        ("https://api.kimi.com/coding/v1" | "https://api.kimi.ai/coding/v1" | "https://api.kimi.com/coding" | "https://api.kimi.ai/coding", "anthropic") |
        ("https://api.kimi.com/coding/v1" | "https://api.kimi.ai/coding/v1", "chat" | "responses") =>
            ("kimi","unknown","codingPlanEndpoint","approvedInteractiveToolsOnly",KIMI_CODE,None,"Kimi Code 文档指定编程工具接入，产品开发应使用开放平台；未确认本入口模型目录。不得因地址自动认定会员或获得执行许可。"),
        ("https://open.bigmodel.cn/api/paas/v4", "chat") =>
            ("zhipu","unknown","standardApiEndpoint","standardApi",GLM,Some("https://docs.bigmodel.cn/cn/guide/start/model-overview"),"普通 API 文档有模型说明，未确认该地址支持模型目录。"),
        ("https://open.bigmodel.cn/api/coding/paas/v4", "chat") =>
            ("zhipu","unknown","codingPlanEndpoint","approvedInteractiveToolsOnly",GLM_CODE,None,"Coding Plan 文档针对指定编程工具；未确认模型目录。"),
        ("https://open.bigmodel.cn/api/anthropic/v1", "anthropic") |
        ("https://open.bigmodel.cn/api/v1", "responses") =>
            ("zhipu","unknown","sharedEndpointUnknown","verifyVendorScope",GLM_CODE,Some(GLM),"普通 API 与套餐可能共享接口；不能从 URL 认定套餐，使用套餐时需核实厂商指定工具范围。"),
        ("https://api.minimax.cn/v1", "chat" | "responses") =>
            ("minimax","sameEndpoint","sharedEndpointUnknown","verifyVendorScope",MINIMAX_CN_OPENAI,Some(MINIMAX_CN_PLAN),MINIMAX_DEFAULT_NOTE),
        ("https://api.minimax.cn/anthropic/v1", "anthropic") =>
            ("minimax","sameEndpoint","sharedEndpointUnknown","verifyVendorScope",MINIMAX_CN_ANTHROPIC,Some(MINIMAX_CN_PLAN),MINIMAX_DEFAULT_NOTE),
        ("https://api.minimax.io/v1", "chat" | "responses") =>
            ("minimax","sameEndpoint","sharedEndpointUnknown","verifyVendorScope",MINIMAX_GLOBAL_OPENAI,Some(MINIMAX_GLOBAL_PLAN),MINIMAX_DEFAULT_NOTE),
        ("https://api.minimax.io/anthropic/v1", "anthropic") =>
            ("minimax","sameEndpoint","sharedEndpointUnknown","verifyVendorScope",MINIMAX_GLOBAL_ANTHROPIC,Some(MINIMAX_GLOBAL_PLAN),MINIMAX_DEFAULT_NOTE),
        ("https://api-us.minimax.io/v1", "chat" | "responses") |
        ("https://api-us.minimax.io/anthropic/v1", "anthropic") =>
            ("minimax","unknown","standardApiEndpoint","standardApi","https://platform.minimax.io/docs/guides/text-generation",None,"官方可选美区入口由合作方托管，仅为指定模型提供按量付费服务；该地址的模型目录尚未核实。不是 M Plan 入口。"),
        ("http://127.0.0.1:11434/v1", "chat") =>
            ("ollama","sameEndpoint","operatorControlledGateway","verifyOperatorScope","https://docs.ollama.com/api/openai-models",None,"本机地址不保证实际本地计算；目录可能包括云端模型。"),
        ("http://127.0.0.1:3425/v1", "chat") =>
            ("magpie","sameEndpoint","operatorControlledGateway","verifyOperatorScope","https://github.com/yetone/magpie/issues/1281",Some("https://github.com/yetone/magpie"),"网关目录受访问凭据及网关配置控制；本机地址不证明真实服务商、收费方式或本地计算。"),
        _ => return None,
    };
    let mut value = json!({
        "provider": provider,
        "catalogMode": catalog,
        "billingScopeHint": scope,
        "allowedRuntimeGuidance": runtime,
        "sourceUrl": source,
        "checkedAt": if provider == "minimax" || (provider == "deepseek" && base != "https://api.deepseek.com/v1") { "2027-01-01" } else { "2026-12-30" },
        "entitlementStatus": "unknown",
        "authenticationStatus": "notChecked",
        "billingStatus": "unknown",
        "note": note,
    });
    if let Some(url) = related {
        value["relatedSourceUrl"] = json!(url);
    }
    Some(value)
}
