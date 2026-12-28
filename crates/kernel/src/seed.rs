//! A fully separate, explicitly chosen workspace. No paths from user settings.
use super::{error, ledger};
use chrono::{Duration, Local, NaiveDate};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::Path,
};

const RECEIPT: &[u8] = include_bytes!("../../../docs/examples/J1/青禾送货回单-v1-虚构样例.pdf");
pub(crate) const EVIDENCE: &str = "01 证据/青禾送货回单-v1.pdf";
fn put(path: &Path, data: &[u8]) -> Result<(), String> {
    if path.is_file() && fs::read(path).map_err(error)? == data {
        return Ok(());
    }
    fs::create_dir_all(path.parent().unwrap()).map_err(error)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(error)?;
    file.write_all(data)
        .and_then(|_| file.sync_all())
        .map_err(error)
}
fn sample(root: &Path, key: &str, op: &str, mut p: Value) -> Result<Value, String> {
    p["requestId"] = json!(format!("demo-v1-{key}"));
    p["actor"] = json!("我");
    ledger(root, op, &p)
}
pub(crate) fn ensure(root: &Path) -> Result<(), String> {
    let marker = root.join(".example-ready");
    if marker.is_file() {
        return Ok(());
    }
    let start = root.join(".example-date");
    if !start.exists() {
        put(&start, Local::now().date_naive().to_string().as_bytes())?
    }
    let today: NaiveDate = fs::read_to_string(start)
        .map_err(error)?
        .parse()
        .map_err(error)?;
    let day = |n| (today + Duration::days(n)).to_string();
    for (i, (name, client, kind, line, owner, stage, next, review, blocker)) in [
        (
            "青禾设备采购争议",
            "青禾科技",
            "诉讼",
            "一审",
            "我",
            "答复稿待复核",
            "核对答复稿第 3 段与回单第 2 页",
            day(0),
            "",
        ),
        (
            "云岚技术许可",
            "云岚智能",
            "非诉",
            "谈判",
            "我",
            "条款磋商",
            "核对关联企业使用是否涉及再许可",
            String::new(),
            "",
        ),
        (
            "澄江货运追偿",
            "澄江物流",
            "诉讼",
            "执行",
            "",
            "新线索待核",
            "指派经办人核实新增财产线索",
            String::new(),
            "尚未分派",
        ),
        (
            "禾谷商标争议",
            "禾谷食品",
            "诉讼",
            "异议答辩",
            "我",
            "通知待核",
            "核对两版通知的日期差异",
            String::new(),
            "通知版本有变化",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let m = sample(
            root,
            &format!("{i}-start"),
            "matter.create",
            json!({
                "name":name,"client":client,"kind":kind,"branchName":line
            }),
        )?;
        let id = &m["id"];
        let bid = &m["branches"][0]["id"];
        sample(
            root,
            &format!("{i}-accepted"),
            "matter.update",
            json!({"id":id,"revision":1,"accepted":true}),
        )?;
        sample(
            root,
            &format!("{i}-progress"),
            "branch.update",
            json!({"id":id,"branchId":bid,"revision":2,
            "owner":owner,"stage":stage,"next":next,"reviewAt":review,"blocker":blocker}),
        )?;
        let dir = Path::new(m["path"].as_str().ok_or("示例路径不可读")?);
        match i{
            0=>{
                put(&dir.join(EVIDENCE),RECEIPT)?;
                put(&dir.join("00 收件/客户转发-送货回单.pdf"),RECEIPT)?;
                put(&dir.join("00 收件/补件说明.txt"),"材料清单（虚构）\n本批含送货回单一份。客户称尚未找到设备调试记录。请把签收与验收分别标明。\n".as_bytes())?;
                put(&dir.join("01 证据/往来邮件/验收安排.md"),"# 交付后的来信（虚构）\n\n收货人表示仅核对箱数，性能测试另行安排。来信所述日期和发件人身份待核对。\n".as_bytes())?;
                put(&dir.join("03 办理/保全待核事项.md"),"# 保全工作备忘（虚构）\n\n- [ ] 核对担保材料清单\n- [ ] 等待设备序列号和存放地址\n".as_bytes())?;
                put(&dir.join("02 文书/答复稿-v2.docx"),&super::sample_doc::sample_docx()?)?;
                put(&dir.join("02 文书/答复稿-v2.md"),
                    "# 答复稿 v2\n\n（仅供演示，全部内容虚构）\n\n一、双方约定分批交付设备。\n\n二、对方已在送货回单上签字。\n\n三、据此，买方已签收全部设备并完成技术验收。\n\n内部待核：回单第 2 页记载的签收范围能否支持最后一句？\n".as_bytes())?;
                let b=sample(root,"preservation","branch.add",json!({"id":id,"revision":3,"name":"保全","owner":"周律师",
                    "stage":"等待担保材料","next":"向客户收齐担保材料","reviewAt":day(2)}))?;
                sample(root,"draft","work.record",json!({"id":id,"revision":4,"branchId":bid,"note":"已整理第二版答复稿。第 3 段待对照送货回单原文。","minutes":25,"reference":{"path":EVIDENCE,"page":2,"version":format!("sha256:{:x}",Sha256::digest(RECEIPT)),"paragraph":"三、据此，买方已签收全部设备并完成技术验收。"},"review":{"action":"提交","subject":"答复稿 v2 · 第 3 段","owner":"我","reviewAt":day(0)},"next":"核对答复稿第 3 段与回单第 2 页"}))?;
                sample(root,"followup","work.record",json!({"id":id,"revision":5,"branchId":b["branches"][1]["id"],"note":"周律师跟进担保材料，约好两天后回看。","minutes":10}))?;
            }
            1=>put(&dir.join("来件/许可条款-v3.md"),"# 许可条款 v3（虚构样例）\n\n来件建议在关联企业范围内使用。我方已明确不允许再许可，关联方边界尚待协商。\n".as_bytes())?,
            2=>put(&dir.join("线索待核.txt"),"虚构样例。收到一份设备清单，权属与现状都未核实。".as_bytes())?,
            _=>{
                put(&dir.join("通知-v1.txt"),"虚构样例。已登记通知，需对照新版本。".as_bytes())?;
                put(&dir.join("通知-v2.txt"),"虚构样例。通知日期有变化，尚未核实。".as_bytes())?;
            }
        }
    }
    put(&marker, b"1")
}
