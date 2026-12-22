//! 流程图模板：基本、创意、数据、泳道、BPMN、事件、IDEF、SDL、工作流程、审计。
//!
//! 每个模板一个 `build_*`，登记在 [`super::registry`]。流程图的套路：主流程竖着走（`column`），
//! 分支从判断框的右侧（或左侧）出去再汇回主流程；泳道图横着跨泳道走。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;

/// 流程图模板的配色：商务蓝。
const THEME: &str = "business";
/// 主流程相邻两步之间的距离（pt）。
const STEP: f64 = 32.0;
/// 旁路节点离主流程的距离（pt）。
const SIDE: f64 = 56.0;

/// 订单处理流程：库存判断走两条路，缺货的一路到货后汇回拣货。
pub(super) fn order() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [submit, stock, pay, pick, ship, done] = b.column(
        160.0,
        0.0,
        STEP,
        [
            n(Terminator, "提交订单").strong(),
            n(Decision, "库存充足？").accent(),
            n(Process, "在线支付"),
            n(Process, "仓库拣货"),
            n(Process, "物流配送"),
            n(Terminator, "订单完成").strong(),
        ],
    );
    b.link(submit, B, stock, T, l(""));
    b.link(stock, B, pay, T, l("是"));
    b.link(pay, B, pick, T, l(""));
    b.link(pick, B, ship, T, l(""));
    b.link(ship, B, done, T, l(""));
    let backorder = b.beside(n(Process, "缺货登记"), stock, R, SIDE);
    let notice = b.beside(
        n(Process, "通知客户预计发货时间").soft(),
        backorder,
        B,
        STEP,
    );
    b.link(stock, R, backorder, L, l("否"));
    b.link(backorder, B, notice, T, l(""));
    b.link(notice, B, pick, R, l("到货后"));
    b
}

/// 请假审批流程：三天以内部门经理批，超过三天要分管领导批。
pub(super) fn leave() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [submit, manager, days, record, done] = b.column(
        180.0,
        0.0,
        STEP,
        [
            n(Terminator, "提交请假申请").strong(),
            n(Process, "部门经理审批"),
            n(Decision, "3 天以内？").accent(),
            n(Process, "人力资源备案"),
            n(Terminator, "请假生效").strong(),
        ],
    );
    b.link(submit, B, manager, T, l(""));
    b.link(manager, B, days, T, l("批准"));
    let revise = b.beside(n(Process, "补充请假材料").soft(), manager, L, SIDE);
    b.link(manager, L, revise, R, l("退回"));
    b.link(revise, T, submit, L, l(""));
    b.link(days, B, record, T, l("是"));
    b.link(record, B, done, T, l(""));
    let boss = b.beside(n(Process, "分管领导审批"), days, R, SIDE);
    b.link(days, R, boss, L, l("否"));
    b.link(boss, B, record, R, l("批准后"));
    b
}

/// 用户注册流程：验证码不对就地提示并回到填写那一步。
pub(super) fn signup() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [open, form, valid, setup, done] = b.column(
        200.0,
        0.0,
        STEP,
        [
            n(Terminator, "打开注册页").strong(),
            n(Data, "填写手机号与验证码"),
            n(Decision, "验证码正确？").accent(),
            n(Process, "设置登录密码"),
            n(Terminator, "注册成功").strong(),
        ],
    );
    b.link(open, B, form, T, l(""));
    b.link(form, B, valid, T, l(""));
    b.link(valid, B, setup, T, l("是"));
    b.link(setup, B, done, T, l(""));
    let retry = b.beside(n(Process, "提示错误并重新发送"), valid, R, SIDE);
    b.part(
        retry,
        &crate::engine::model::new_id(),
        crate::engine::diagram_parts::PartRole::RetryStep,
        None,
    );
    b.link(valid, R, retry, L, l("否"));
    b.link(retry, T, form, R, l(""));
    b
}

/// 项目周报流程：有风险事项的先定应对措施，再并回周报。
pub(super) fn weekly() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [remind, collect, merge, risk] = b.column(
        170.0,
        0.0,
        28.0,
        [
            n(Terminator, "周五 16:00 自动提醒").strong(),
            n(Process, "成员填写本周进展"),
            n(Process, "项目经理汇总"),
            n(Decision, "有风险事项？").accent(),
        ],
    );
    b.link(remind, B, collect, T, l(""));
    b.part(
        merge,
        &crate::engine::model::new_id(),
        crate::engine::diagram_parts::PartRole::ReportSummary,
        None,
    );
    b.link(collect, B, merge, T, l(""));
    b.link(merge, B, risk, T, l(""));
    let plan = b.beside(n(Process, "制定应对措施"), risk, R, SIDE);
    let [report, send] = b.column(
        170.0,
        b.bottom(risk) + 28.0,
        28.0,
        [
            n(Document, "生成周报文档"),
            n(Terminator, "发送周报").strong(),
        ],
    );
    b.link(risk, R, plan, L, l("有"));
    b.link(risk, B, report, T, l("无"));
    b.link(report, B, send, T, l(""));
    b.link(plan, B, report, R, l(""));
    b
}

/// 系统上线流程：代码评审与预发布验证各有一道回退。
pub(super) fn release() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [submit, review, staging, verify] = b.column(
        220.0,
        0.0,
        STEP,
        [
            n(Terminator, "提交上线申请").strong(),
            n(Decision, "评审通过？").accent(),
            n(Process, "预发布环境验证"),
            n(Decision, "验证通过？").accent(),
        ],
    );
    let fix = b.beside(n(Process, "修改代码并补充测试"), review, R, SIDE);
    let rollback = b.beside(n(Process, "回滚版本并排查"), verify, R, SIDE);
    let [prod, watch, done] = b.column(
        220.0,
        b.bottom(verify) + STEP,
        STEP,
        [
            n(Process, "生产环境发布"),
            n(Delay, "观察监控 24 小时"),
            n(Terminator, "上线完成").strong(),
        ],
    );
    b.link(submit, B, review, T, l(""));
    b.link(review, B, staging, T, l("是"));
    b.link(staging, B, verify, T, l(""));
    b.link(verify, B, prod, T, l("是"));
    b.link(prod, B, watch, T, l(""));
    b.link(watch, B, done, T, l(""));
    for node in [fix, rollback] {
        b.part(
            node,
            &crate::engine::model::new_id(),
            crate::engine::diagram_parts::PartRole::RetryStep,
            None,
        );
    }
    b.link(review, R, fix, L, l("否"));
    b.link(fix, T, submit, R, l(""));
    b.link(verify, R, rollback, L, l("否"));
    b.link(rollback, T, fix, B, l("排查后修改"));
    b
}

/// 客户支持流程：一线解决不了就升级二线，解决后统一确认并关单。
pub(super) fn support() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [receive, triage, mine, remote, confirm, close] = b.column(
        150.0,
        0.0,
        30.0,
        [
            n(Terminator, "收到客户工单").strong(),
            n(Process, "问题分类与分级"),
            n(Decision, "一线可解决？").accent(),
            n(Process, "远程协助处理"),
            n(Process, "客户确认解决"),
            n(Terminator, "关闭工单").strong(),
        ],
    );
    b.link(receive, B, triage, T, l(""));
    b.link(triage, B, mine, T, l(""));
    b.link(mine, B, remote, T, l("是"));
    b.link(remote, B, confirm, T, l(""));
    b.link(confirm, B, close, T, l(""));
    let escalate = b.beside(n(Process, "升级到二线支持"), mine, R, SIDE);
    let onsite = b.beside(n(Process, "研发定位并修复"), escalate, B, 30.0);
    b.link(mine, R, escalate, L, l("否"));
    b.link(escalate, B, onsite, T, l(""));
    b.link(onsite, B, confirm, R, l(""));
    b
}

/// 创意筛选流程：头脑风暴收来的点子分头做市场与技术评估，达标就立项。
pub(super) fn ideation() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let storm = b.put(n(Cloud, "头脑风暴").strong().scale(0.8), 300.0, 40.0);
    let collect = b.put(n(Process, "收集创意点子"), 300.0, 140.0);
    let market = b.put(n(Hexagon, "市场可行性").sized(130.0, 80.0), 150.0, 240.0);
    let tech = b.put(n(Hexagon, "技术可行性").sized(130.0, 80.0), 450.0, 240.0);
    let pass = b.put(n(Decision, "得分达标？").accent(), 300.0, 350.0);
    let incubate = b.put(n(Terminator, "立项孵化").strong(), 300.0, 445.0);
    let archive = b.beside(n(Document, "归入创意库").soft(), pass, R, 50.0);
    b.link(storm, B, collect, T, l(""));
    b.link(collect, B, market, T, l(""));
    b.link(collect, B, tech, T, l(""));
    b.link(market, B, pass, T, l(""));
    b.link(tech, B, pass, T, l(""));
    b.link(pass, B, incubate, T, l("是"));
    b.link(pass, R, archive, L, l("否"));
    b
}

/// 数据入库流程（数据流程图）：三个来源的数据抽取、清洗后进数据仓库，再出报表。
pub(super) fn etl() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let store = |name| n(Cylinder, name).sized(70.0, 96.0).soft();
    let orders = b.put(store("订单库"), 150.0, 48.0);
    let users = b.put(store("用户库"), 300.0, 48.0);
    let logs = b.put(n(Document, "行为日志").soft(), 450.0, 48.0);
    let extract = b.put(n(Process, "数据抽取"), 300.0, 162.0);
    let clean = b.put(n(Process, "清洗与转换"), 300.0, 258.0);
    let rules = b.beside(n(Document, "转换规则").soft(), clean, L, 50.0);
    let junk = b.beside(n(Data, "异常数据").soft(), clean, R, 50.0);
    let warehouse = b.put(
        n(Cylinder, "数据仓库").sized(70.0, 96.0).accent(),
        300.0,
        372.0,
    );
    let calc = b.beside(n(Process, "指标计算"), warehouse, R, 40.0);
    let report = b.beside(n(Document, "经营分析报表"), calc, R, 40.0);
    b.link(orders, B, extract, T, l(""));
    b.link(users, B, extract, T, l(""));
    b.link(logs, B, extract, T, l(""));
    b.link(extract, B, clean, T, l(""));
    b.link(rules, R, clean, L, l(""));
    b.link(clean, B, warehouse, T, l(""));
    b.link(clean, R, junk, L, l(""));
    b.link(warehouse, R, calc, L, l(""));
    b.link(calc, R, report, L, l(""));
    b
}

/// 采购申请泳道图：申请人、部门经理、财务、采购四条泳道，预算不够退回修改。
pub(super) fn purchase() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let lanes = b.lanes(
        40.0,
        0.0,
        760.0,
        120.0,
        &["申请人", "部门经理", "财务", "采购"],
    );
    let (applicant, manager, finance, buyer) = (lanes[0], lanes[1], lanes[2], lanes[3]);
    let fill = b.put(n(Process, "填写采购申请"), 116.0, applicant);
    let approve = b.put(n(Decision, "是否同意？").accent(), 266.0, manager);
    let revise = b.put(n(Process, "退回修改").soft(), 266.0, applicant);
    let budget = b.put(n(Process, "预算审核"), 416.0, finance);
    let pay = b.put(n(Process, "办理付款"), 566.0, finance);
    let order = b.put(n(Process, "下单采购"), 566.0, buyer);
    let stock = b.put(n(Process, "到货入库"), 716.0, buyer);
    let accept = b.put(n(Process, "验收物资"), 716.0, applicant);
    b.link(fill, B, approve, T, l(""));
    b.link(approve, T, revise, B, l("否"));
    b.link(revise, L, fill, R, l(""));
    b.link(approve, B, budget, T, l("是"));
    b.link(budget, R, pay, L, l(""));
    b.link(pay, B, order, T, l(""));
    b.link(order, R, stock, L, l(""));
    b.link(stock, T, accept, B, l(""));
    b
}

/// 开票流程（BPMN）：客户、销售部、财务部三条泳道，带开始 / 结束事件与排他网关。
pub(super) fn invoice() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let lanes = b.lanes(40.0, 0.0, 760.0, 120.0, &["客户", "销售部", "财务部"]);
    let (customer, sales, finance) = (lanes[0], lanes[1], lanes[2]);
    let start = b.put(n(BpmnStart, "").sized(28.0, 28.0), 70.0, finance);
    let issue = b.put(n(BpmnUser, "开具发票").sized(120., 60.), 170.0, finance);
    let gate = b.put(n(BpmnExclusive, "").sized(44.0, 44.0), 330.0, finance);
    let deliver = b.put(n(Process, "交付客户"), 490.0, finance);
    let received = b.put(n(Process, "确认收款"), 650.0, finance);
    let end = b.put(n(BpmnEnd, "").sized(28.0, 28.0).strong(), 756.0, finance);
    let sign = b.put(n(Process, "签收发票"), 490.0, customer);
    let pay = b.put(n(Process, "支付款项"), 650.0, customer);
    let apply = b.put(n(Process, "提交开票申请"), 170.0, sales);
    let correct = b.put(n(Process, "更正订单信息").soft(), 330.0, sales);
    b.link(start, R, issue, L, l(""));
    b.link(issue, R, gate, L, l(""));
    b.link(gate, R, deliver, L, l("通过"));
    b.link(deliver, T, sign, B, l(""));
    b.link(sign, R, pay, L, l(""));
    b.link(pay, B, received, T, l(""));
    b.link(received, R, end, L, l(""));
    b.link(apply, B, issue, T, l(""));
    b.link(gate, T, correct, B, l("不通过"));
    b.link(correct, L, apply, R, l(""));
    b
}

/// 设备告警事件流程（事件流程图）：一般告警记录观察，严重告警电话值班工程师。
pub(super) fn alarm() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [fire, rank, major, call, diagnose, recover, close] = b.column(
        300.0,
        0.0,
        28.0,
        [
            n(Terminator, "产生告警事件").strong(),
            n(Process, "告警分级"),
            n(Decision, "严重故障？").accent(),
            n(Process, "电话通知值班工程师"),
            n(Process, "远程诊断"),
            n(Decision, "可以恢复？").accent(),
            n(Process, "关闭告警"),
        ],
    );
    b.part(
        major,
        &crate::engine::model::new_id(),
        crate::engine::diagram_parts::PartRole::AlarmLevel,
        None,
    );
    b.link(fire, B, rank, T, l(""));
    b.link(rank, B, major, T, l(""));
    b.link(major, B, call, T, l("是"));
    b.link(call, B, diagnose, T, l(""));
    b.link(diagnose, B, recover, T, l(""));
    b.link(recover, B, close, T, l("是"));
    let watch = b.beside(n(Delay, "记录并持续观察").soft(), major, R, SIDE);
    let dispatch = b.beside(n(PredefinedProcess, "派单现场处理"), recover, L, SIDE);
    use crate::engine::diagram_parts::PartRole;
    b.part(
        call,
        &crate::engine::model::new_id(),
        PartRole::AlarmCritical,
        None,
    );
    b.part(
        watch,
        &crate::engine::model::new_id(),
        PartRole::AlarmGeneral,
        None,
    );
    b.link(major, R, watch, L, l("否"));
    b.link(watch, B, close, R, l(""));
    b.link(recover, L, dispatch, R, l("否"));
    b.link(dispatch, B, close, L, l(""));
    b
}

/// 装配工艺流程（IDEF0）：活动框从左到右，控制从上方进、机制从下方进、输入输出在两端。
pub(super) fn assemble() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let material = b.put(n(Data, "原材料").sized(90.0, 50.0).soft(), 50.0, 280.0);
    let inspect = b.put(n(Process, "A1 来料检验"), 195.0, 280.0);
    let preassemble = b.put(n(Process, "A2 零件预装"), 385.0, 280.0);
    let final_assemble = b.put(n(Process, "A3 整机装配"), 575.0, 280.0);
    let product = b.put(n(Document, "成品").sized(90.0, 60.0).strong(), 730.0, 280.0);
    let control = |name| n(Rectangle, name).sized(100.0, 36.0).soft();
    let c1 = b.put(control("检验标准"), 195.0, 80.0);
    let c2 = b.put(control("工艺文件"), 385.0, 80.0);
    let c3 = b.put(control("作业指导书"), 575.0, 80.0);
    let mechanism = |name| n(Rectangle, name).sized(100.0, 36.0).hollow();
    let m1 = b.put(mechanism("质检员"), 195.0, 480.0);
    let m2 = b.put(mechanism("装配工"), 385.0, 480.0);
    let m3 = b.put(mechanism("装配工"), 575.0, 480.0);
    b.link(material, R, inspect, L, l(""));
    b.link(inspect, R, preassemble, L, l("合格零件"));
    b.link(preassemble, R, final_assemble, L, l("部件"));
    b.link(final_assemble, R, product, L, l("整机"));
    b.link(c1, B, inspect, T, l(""));
    b.link(c2, B, preassemble, T, l(""));
    b.link(c3, B, final_assemble, T, l(""));
    b.link(m1, T, inspect, B, l(""));
    b.link(m2, T, preassemble, B, l(""));
    b.link(m3, T, final_assemble, B, l(""));
    b
}

/// 自动售货机流程（SDL 图）：系统框里是状态迁移，框外的顾客经信号线驱动它。
pub(super) fn vending() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let machine = b.put_at(
        n(Rectangle, "自动售货机")
            .sized(700.0, 220.0)
            .hollow()
            .left()
            .top(),
        50.0,
        100.0,
    );
    let customer = b.put(n(Ellipse, "顾客").soft(), 400.0, 40.0);
    let state = |name| n(RoundedRectangle, name).sized(110.0, 46.0);
    let idle = b.put(state("等待投币"), 170.0, 200.0);
    let funded = b.put(state("已投币"), 330.0, 200.0);
    let dispensing = b.put(state("出货中"), 490.0, 200.0);
    let change = b.put(state("找零").strong(), 650.0, 200.0);
    b.link(idle, R, funded, L, l("投币"));
    b.link(funded, R, dispensing, L, l("选择商品"));
    b.link(dispensing, R, change, L, l("出货完成"));
    b.link(change, B, idle, B, l("退币完成").curve());
    // 信号线：虚线、开口箭头
    b.link(customer, A, idle, A, l("投币信号").dash().straight().open());
    b.link(
        customer,
        A,
        funded,
        A,
        l("选择信号").dash().straight().open(),
    );
    b.move_to_back(machine);
    b
}

/// 财务审计流程（审计流程图）：发现异常就扩大抽样，再汇总、确认、出报告。
pub(super) fn audit_finance() -> Sketch {
    let mut b = Sketch::portrait(THEME);
    let [start, data, test, found, summary, confirm, report, done] = b.column(
        240.0,
        0.0,
        30.0,
        [
            n(Terminator, "审计立项").strong(),
            n(Data, "获取账簿与凭证"),
            n(Process, "内部控制测试"),
            n(Decision, "发现异常？").accent(),
            n(Process, "汇总审计发现"),
            n(Process, "与管理层确认"),
            n(Document, "出具审计报告"),
            n(Terminator, "审计结束").strong(),
        ],
    );
    b.link(start, B, data, T, l(""));
    b.link(data, B, test, T, l(""));
    b.link(test, B, found, T, l(""));
    b.link(found, B, summary, T, l("否"));
    b.link(summary, B, confirm, T, l(""));
    b.link(confirm, B, report, T, l(""));
    b.link(report, B, done, T, l(""));
    let wider = b.beside(n(Process, "扩大抽样范围"), found, R, SIDE);
    b.link(found, R, wider, L, l("是"));
    b.link(wider, B, summary, R, l(""));
    b
}
